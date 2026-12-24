// The cosmetics Fortnite downloads as they're needed, read from the cache it keeps them in (read only).
//
// pakchunk100iad has no data in the install, only an index (.uondemandtoc). What the game fetches of it goes to
// Saved/PersistentDownloadDir/IoStore/InstallCache: blocks/*.ucas hold the files' compressed blocks as they are in a pak,
// and cas.jrn says where. This puts the two together as a container CUE4Parse can mount.
using System.Text;
using System.Text.RegularExpressions;
using CUE4Parse.Compression;
using CUE4Parse.UE4.IO.Objects;

static class Cache {
    const int BlockSize = 0x10000;
    record Chunk(byte[] Id, int Raw, int[] Blocks, byte[] Data);

    /// The cached part of the container (its .utoc and .ucas), with its container header; null if nothing of it is cached.
    public static (byte[] utoc, byte[] ucas, byte[] header)? Open(string index, string saved) {
        var folder = Path.Combine(saved, "PersistentDownloadDir", "IoStore", "InstallCache");
        if (!File.Exists(index) || !File.Exists(Path.Combine(folder, "cas.jrn"))) return null;
        var toc = File.ReadAllBytes(index);
        var places = Journal(Read(Path.Combine(folder, "cas.jrn")));
        var stores = Directory.GetFiles(Path.Combine(folder, "blocks"), "*.ucas").ToDictionary(f => Convert.ToInt32(Path.GetFileNameWithoutExtension(f), 16), Read);
        var chunks = Chunks(toc, places, stores);
        if (chunks.Count == 0) return null;
        // The header (what each package imports) comes at the end of the index, so take everything from its magic and version.
        int header = toc.AsSpan().IndexOf((ReadOnlySpan<byte>)[0x6e, 0x43, 0x6f, 0x49, 7, 0, 0, 0]);
        if (header < 0) throw new Exception("No container header in " + index);
        var (utoc, ucas) = Container(chunks);
        return (utoc, ucas, toc[header..]);
    }

    // The game may be running and writing to them.
    static byte[] Read(string file) {
        using var f = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        var d = new byte[f.Length];
        return d[..f.ReadAtLeast(d, d.Length, false)];
    }

    // 24-byte records of a file's place: u32 1, u32 block file, u32 offset, 12-byte key (others are block files made or dropped).
    static Dictionary<string, (int block, int at)> Journal(byte[] j) {
        var places = new Dictionary<string, (int, int)>();
        for (int o = 32; o + 24 <= j.Length; o += 24) {
            if (BitConverter.ToInt32(j, o) != 1) continue;
            var key = Convert.ToHexString(j, o + 12, 12);
            places[key] = (BitConverter.ToInt32(j, o + 4), BitConverter.ToInt32(j, o + 8)); // the last one counts
        }
        return places;
    }

    // The index lists n 12-byte file ids in order, then for each a 36-byte entry: 12-byte key, 8 bytes on where to download it,
    // u32 size, u32 compressed size, then the one block's compressed size and hash, or (top bit set) where its blocks' sizes
    // start in the u32 table after the entries, and how many there are.
    static List<Chunk> Chunks(byte[] toc, Dictionary<string, (int block, int at)> places, Dictionary<int, byte[]> stores) {
        int U(int o) => BitConverter.ToInt32(toc, o);
        int count = Enumerable.Range(2, 400).Select(i => 4 * i).First(o => U(o) == BlockSize && U(o - 8) > 0 && U(o - 4) > 0) - 8, n = U(count);
        bool Ids(int o) => Enumerable.Range(0, 1000).All(i => toc[o + 12 * i + 11] < 20 && toc.AsSpan(o + 12 * i, 12).SequenceCompareTo(toc.AsSpan(o + 12 * i + 12, 12)) < 0);
        int ids = count;
        while (!Ids(ids)) ids += 4;
        int entries = ids + 12 * n, sizes = entries + 36 * n;
        var found = new List<Chunk>();
        for (int i = 0; i < n; i++) {
            int e = entries + 36 * i;
            if (!places.TryGetValue(Convert.ToHexString(toc, e, 12), out var place) || !stores.TryGetValue(place.block, out var store)) continue;
            int raw = U(e + 20), packed = U(e + 24), first = U(e + 28);
            var blocks = first >= 0 ? [first] : Enumerable.Range(0, U(e + 32)).Select(b => U(sizes + 4 * ((first & 0x7fffffff) + b))).ToArray();
            if (blocks.Sum(b => (b + 15) & ~15) != packed) throw new Exception("The index isn't laid out as expected: this is for build 44.10");
            if (place.at + packed <= store.Length) found.Add(new(toc[(ids + 12 * i)..(ids + 12 * i + 12)], raw, blocks, store[place.at..(place.at + packed)]));
        }
        return found;
    }

    static byte[] Unpack(Chunk c) {
        var d = new byte[c.Raw];
        for (int b = 0, from = 0, to = 0; b < c.Blocks.Length; from += (c.Blocks[b++] + 15) & ~15, to += BlockSize) {
            int size = Math.Min(BlockSize, c.Raw - to);
            if (c.Blocks[b] == size) c.Data.AsSpan(from, size).CopyTo(d.AsSpan(to));
            else Compression.Decompress(c.Data, from, c.Blocks[b], d, to, size, CompressionMethod.Oodle);
        }
        return d;
    }

    // Files are listed by id. A package's own name is among the strings in it, and hashes to its id.
    static string? NameOf(Chunk c) {
        ulong id = BitConverter.ToUInt64(c.Id);
        byte[] d;
        try { d = Unpack(c); } catch (Exception) { return null; } // being written, or replaced since
        foreach (Match m in Regex.Matches(Encoding.Latin1.GetString(d), @"/\w+/[\w/.+-]+")) {
            // Names are stored without separators, so the next one can run into it.
            for (int n = m.Length; n > 6; n--) if (FPackageId.FromName(m.Value[..n]).id == id) return m.Value[..n];
        }
        return null;
    }

    static (byte[] utoc, byte[] ucas) Container(List<Chunk> all) {
        var names = all.Where(c => c.Id[11] == 1).AsParallel().Select(c => (id: BitConverter.ToUInt64(c.Id), name: NameOf(c))).Where(x => x.name != null).ToDictionary(x => x.id, x => x.name!);
        var chunks = all.Where(c => names.ContainsKey(BitConverter.ToUInt64(c.Id)) && c.Id[11] is 1 or 2).ToList();
        MemoryStream cas = new(), offsets = new(), blocks = new(), index = new(), strings = new();
        void Big(Stream s, long v, int bytes) { for (int i = bytes - 1; i >= 0; i--) s.WriteByte((byte)(v >> (8 * i))); }
        void Little(Stream s, long v, int bytes) { for (int i = 0; i < bytes; i++) s.WriteByte((byte)(v >> (8 * i))); }
        void Text(Stream s, string t) { Little(s, t.Length + 1, 4); s.Write(Encoding.ASCII.GetBytes(t + "\0")); }
        int blockCount = 0;
        foreach (var c in chunks) {
            Big(offsets, (long)blockCount * BlockSize, 5); Big(offsets, c.Raw, 5);
            for (int b = 0, from = 0; b < c.Blocks.Length; from += (c.Blocks[b++] + 15) & ~15, blockCount++) {
                int size = Math.Min(BlockSize, c.Raw - b * BlockSize);
                Little(blocks, cas.Length + from, 5); Little(blocks, c.Blocks[b], 3); Little(blocks, size, 3); blocks.WriteByte((byte)(c.Blocks[b] == size ? 0 : 1));
            }
            cas.Write(c.Data);
        }
        // One folder, with every file's whole path as its name.
        const uint None = uint.MaxValue;
        Text(index, "../../../");
        Little(index, 1, 4); foreach (var v in new[] { None, None, None, 0u }) Little(index, v, 4);
        Little(index, chunks.Count, 4);
        for (int i = 0; i < chunks.Count; i++) {
            Little(index, i, 4); Little(index, i + 1 < chunks.Count ? i + 1 : None, 4); Little(index, i, 4);
            var name = names[BitConverter.ToUInt64(chunks[i].Id)];
            int cut = name.IndexOf('/', 1);
            Text(strings, (name.StartsWith("/Game/") ? "FortniteGame/Content" : $"FortniteGame/Plugins/GameFeatures/{name[1..cut]}/Content") + name[cut..] + (chunks[i].Id[11] == 1 ? ".uasset" : ".ubulk"));
        }
        Little(index, chunks.Count, 4); strings.WriteTo(index);

        var o = new MemoryStream();
        o.Write("-==--==--==--==-"u8);
        o.WriteByte(5); Little(o, 0, 3);
        foreach (var v in new long[] { 144, chunks.Count, blockCount, 12, 1, 32, BlockSize, index.Length, 1 }) Little(o, v, 4); // header size … partitions
        Little(o, 0x100ad, 8); Little(o, 0, 16); // container and key ids
        o.WriteByte(9); Little(o, 0, 3); // compressed, with a list of files
        Little(o, 0, 4); Little(o, -1, 8); Little(o, 0, 4); // no hash table; one partition of any size
        o.SetLength(144); o.Position = 144;
        foreach (var c in chunks) o.Write(c.Id);
        offsets.WriteTo(o); blocks.WriteTo(o);
        o.Write(Encoding.ASCII.GetBytes("Oodle".PadRight(32, '\0')));
        index.WriteTo(o);
        o.Write(new byte[33 * chunks.Count]); // a hash and flags each, unused
        Console.WriteLine($"{chunks.Count} files from the game's download cache");
        return (o.ToArray(), cas.ToArray());
    }
}
