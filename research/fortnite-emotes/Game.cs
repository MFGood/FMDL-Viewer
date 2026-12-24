// Opens a Fortnite install (read only) with CUE4Parse.
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using CUE4Parse.FileProvider;
using CUE4Parse.MappingsProvider.Usmap;
using CUE4Parse.UE4.IO;
using CUE4Parse.UE4.IO.Objects;
using CUE4Parse.UE4.Versions;

static class Game {
    const BindingFlags Any = BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public;

    /// The files that aren't encrypted, which is all but the few paks of unreleased content, and what the game has downloaded since.
    public static DefaultFileProvider Open(string paks, string usmap) {
        var game = new DefaultFileProvider(paks, SearchOption.TopDirectoryOnly, new VersionContainer(EGame.GAME_UE5_9), StringComparer.OrdinalIgnoreCase) {
            MappingsContainer = new FileUsmapTypeMappingsProvider(usmap),
        };
        game.Initialize();
        game.Mount();
        var field = typeof(IoStoreReader).GetFields(Any).First(f => f.FieldType == typeof(Lazy<FIoContainerHeader>));
        foreach (var reader in game.MountedVfs.OfType<IoStoreReader>()) {
            var id = reader.TocResource.ChunkIds.FirstOrDefault(c => c.ChunkType == (byte)EIoChunkType5.ContainerHeader);
            if (id.ChunkType == (byte)EIoChunkType5.ContainerHeader) field.SetValue(reader, new Lazy<FIoContainerHeader>(() => Header(reader.Read(id))));
        }
        var saved = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "FortniteGame", "Saved");
        if (Cache.Open(Path.Combine(paks, "pakchunk100iad-WindowsClient.uondemandtoc"), saved) is var (utoc, ucas, header)) {
            game.RegisterVfs("cached.utoc", [new MemoryStream(utoc), new MemoryStream(ucas)]);
            game.Mount();
            var cached = game.MountedVfs.OfType<IoStoreReader>().First(r => r.Name == "cached.utoc");
            field.SetValue(cached, new Lazy<FIoContainerHeader>(() => Header(header)));
        }
        game.PostMount();
        return game;
    }

    // Fortnite 44.10's container headers are version 7, which CUE4Parse 1.2.2.202612 can't read. Only the package
    // ids and what each imports are needed: the counts come first, then the ids, then 16-byte entries.
    static FIoContainerHeader Header(byte[] d) {
        if (BitConverter.ToInt32(d, 0) != 0x496f436e || BitConverter.ToInt32(d, 4) != 7) throw new Exception("Unknown container header version: try a newer CUE4Parse without this workaround");
        int n = BitConverter.ToInt32(d, 16), ids = 24, entries = ids + 8 * n;
        var packages = MemoryMarshal.Cast<byte, FPackageId>(d.AsSpan(ids, 8 * n)).ToArray();
        var store = new FFilePackageStoreEntry[n];
        for (int i = 0; i < n; i++) {
            int at = entries + 16 * i, count = BitConverter.ToInt32(d, at), offset = BitConverter.ToInt32(d, at + 4);
            store[i] = (FFilePackageStoreEntry)RuntimeHelpers.GetUninitializedObject(typeof(FFilePackageStoreEntry));
            store[i].ImportedPackages = MemoryMarshal.Cast<byte, FPackageId>(d.AsSpan(count == 0 ? 0 : at + offset, 8 * count)).ToArray();
        }
        var header = (FIoContainerHeader)RuntimeHelpers.GetUninitializedObject(typeof(FIoContainerHeader));
        void Set(string name, object value) => typeof(FIoContainerHeader).GetField(name, Any)!.SetValue(header, value);
        Set("Version", (EIoContainerHeaderVersion)7);
        Set("PackageIds", packages);
        Set("StoreEntries", store);
        Set("OptionalSegmentPackageIds", Array.Empty<FPackageId>());
        Set("OptionalSegmentStoreEntries", Array.Empty<FFilePackageStoreEntry>());
        Set("PackageRedirects", Array.Empty<FIoContainerHeaderPackageRedirect>());
        return header;
    }
}
