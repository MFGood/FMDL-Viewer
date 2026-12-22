// Converts Fortnite's emotes to .emote clips on the PES skeleton (see README.md). Only reads the game's files.
//   dotnet run -c Release -- <Paks folder> <mappings.usmap> <repo's assets folder> [names…]
// writes the emotes in ICONIC.txt to animations/fortnite and all the others to animations/fortnite-local (gitignored).
// With names, only those emotes.
using System.Collections.Concurrent;
using System.Numerics;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.RegularExpressions;
using CUE4Parse.UE4.Assets.Exports.Animation;
using CUE4Parse.UE4.Assets.Exports.Animation.ACL;
using CUE4Parse.UE4.Objects.Core.i18N;
using CUE4Parse.UE4.Objects.Core.Math;
using CUE4Parse.UE4.Objects.UObject;
using CUE4Parse.UE4.Assets;
using CUE4Parse.UE4.Assets.Readers;
using CUE4Parse.UE4.Readers;

const int FPS = 30;
var game = Game.Open(args[0], args[1]);
var assets = args[2];
var only = args.Skip(3).ToHashSet(StringComparer.OrdinalIgnoreCase);

// ---------------------------------------------------------------- skeletons

// PES bone -> Fortnite bone. Its fingers line up joint for joint; its longer spine and neck are thinned out.
var map = new List<(string pes, string fn)> { ("dsk_hip", "pelvis"), ("sk_belly", "spine_03"), ("sk_chest", "spine_05"), ("sk_neck", "neck_01"), ("sk_head", "head") };
foreach (var s in new[] { "l", "r" }) {
    foreach (var (p, f) in new[] { ("sk_shoulder", "clavicle"), ("sk_upperarm", "upperarm"), ("sk_forearm", "lowerarm"), ("sk_hand", "hand"), ("sk_thigh", "thigh"), ("sk_leg", "calf"), ("sk_foot", "foot") }) map.Add(($"{p}_{s}", $"{f}_{s}"));
    foreach (var (p, f) in new[] { ("mata", "01"), ("mcp", "02"), ("pip", "03") }) map.Add(($"skh_thumb_{p}_{s}", $"thumb_{f}_{s}"));
    foreach (var finger in new[] { "index", "middle", "ring", "pinky" })
        foreach (var (p, f) in new[] { ("mata", "metacarpal"), ("mcp", "01"), ("pip", "02"), ("dip", "03") }) map.Add(($"skh_{finger}_{p}_{s}", $"{finger}_{f}_{s}"));
}
var pes = JsonDocument.Parse(File.ReadAllText(Path.Combine(assets, "pes-skeleton.json"))).RootElement;
Vector3 PesPos(string b) { var p = pes.GetProperty(b).GetProperty("pos"); return new(p[0].GetSingle(), p[1].GetSingle(), p[2].GetSingle()); }
string PesParent(string b) => pes.GetProperty(b).GetProperty("parent").GetString() ?? "";
var order = map.Select(m => m.pes).ToList();
var parentIndex = order.Select(b => order.IndexOf(PesParent(b))).ToArray(); // each one's parent is in the list (the hip has none)
// What PES's left thumb bends about, in its rest pose: from the game's hand poses (assets/animations/hands.json).
// A thumb lined up only along its length comes out rolled 30° from Fortnite's.
var thumbHinge = new Vector3(0.886f, 0.314f, -0.344f);

// Fortnite's axes (x the player's left, y forward, z up, left-handed) -> PES's (x left, y up, z forward).
static Vector3 V(FVector v) => new((float)v.X, (float)v.Z, (float)v.Y);
static Quaternion Q(FQuat q) => Quaternion.Normalize(new(-(float)q.X, -(float)q.Z, -(float)q.Y, (float)q.W));

var skeletons = new ConcurrentDictionary<string, Rig>();
var player = game.LoadPackageObject<USkeleton>("/Game/Characters/Player/Male/Male_Avg_Base/Fortnite_M_Avg_Player_Skeleton");
Rig RigOf(UAnimSequence a) {
    var sk = a.Skeleton?.Load<USkeleton>() ?? player; // missing when Resume was needed, which checks it's the player's
    return skeletons.GetOrAdd(sk.GetPathName(), _ => {
        var r = sk.ReferenceSkeleton;
        int n = r.FinalRefBoneInfo.Length;
        var rig = new Rig { Parents = r.FinalRefBoneInfo.Select(b => b.ParentIndex).ToArray(), Ref = r.FinalRefBonePose, Names = r.FinalNameToIndexMap };
        rig.Bones = map.Select(m => rig.Names.TryGetValue(m.fn, out var i) ? i : throw new Exception($"skeleton {sk.Name} has no {m.fn}")).ToArray();
        var (q, p) = rig.World(rig.Ref.Select(t => (Q(t.Rotation), V(t.Translation))).ToArray());
        rig.RestQ = q; rig.RestP = p;
        int At(string b) => rig.Names[map.First(m => m.pes == b).fn];
        rig.Align = Alignments(b => p[At(b)], (b, axis) => Vector3.Transform(axis, q[At(b)]));
        float Leg(Func<string, Vector3> at) => (at("sk_thigh_l") - at("sk_leg_l")).Length() + (at("sk_leg_l") - at("sk_foot_l")).Length();
        rig.Scale = Leg(PesPos) / Leg(b => p[rig.Names[map.First(m => m.pes == b).fn]]);
        return rig;
    });
}

// The turn from each PES bone's rest to where Fortnite's rest pose has it, from the two rigs' joint positions (`fn`).
// Limbs line up along their length, the hand by its fingers and knuckles too, the fingers from there along
// their length. The bones inside the palm (mata) turn with the hand: PES's start further down it than Fortnite's and
// fan out more, so lining them up squeezes the knuckles together. Nothing follows a fingertip's joint, so its direction
// is its bone's own (`axis` gives a Fortnite bone's axis at rest, x being its length and y, here, its hinge).
// The trunk, shoulders and feet keep PES's own rest: both rigs stand upright with their feet flat.
Quaternion[] Alignments(Func<string, Vector3> fn, Func<string, Vector3, Vector3> axis) {
    var turns = order.ToDictionary(b => b, _ => Quaternion.Identity);
    foreach (var s in new[] { "l", "r" }) {
        foreach (var (b, c) in new[] { ("sk_upperarm", "sk_forearm"), ("sk_forearm", "sk_hand"), ("sk_thigh", "sk_leg"), ("sk_leg", "sk_foot") })
            turns[$"{b}_{s}"] = FromTo(PesPos($"{c}_{s}") - PesPos($"{b}_{s}"), fn($"{c}_{s}") - fn($"{b}_{s}"));
        Quaternion Palm(Func<string, Vector3> at) => Basis(at($"skh_middle_mcp_{s}") - at($"sk_hand_{s}"), at($"skh_pinky_mcp_{s}") - at($"skh_index_mcp_{s}"));
        var hand = turns[$"sk_hand_{s}"] = Palm(fn) * Quaternion.Inverse(Palm(PesPos));
        foreach (var finger in new[] { "thumb", "index", "middle", "ring", "pinky" }) {
            var joints = order.Where(b => b.StartsWith($"skh_{finger}_") && b.EndsWith("_" + s)).ToArray();
            for (int i = 0; i < joints.Length; i++) {
                bool tip = i + 1 == joints.Length;
                var from = tip ? PesPos(joints[i]) - PesPos(joints[i - 1]) : PesPos(joints[i + 1]) - PesPos(joints[i]);
                var to = tip ? axis(joints[i], s == "l" ? Vector3.UnitX : -Vector3.UnitX) : fn(joints[i + 1]) - fn(joints[i]);
                turns[joints[i]] = finger == "thumb" ? Basis(to, axis($"skh_thumb_pip_{s}", Vector3.UnitY)) * Quaternion.Inverse(Basis(from, s == "l" ? thumbHinge : thumbHinge * new Vector3(1, -1, -1)))
                    : joints[i].Contains("_mata_") ? hand : FromTo(Vector3.Transform(from, hand), to) * hand;
            }
        }
    }
    return order.Select(b => turns[b]).ToArray();
}
static Quaternion FromTo(Vector3 a, Vector3 b) {
    a = Vector3.Normalize(a); b = Vector3.Normalize(b);
    return Quaternion.Normalize(new(Vector3.Cross(a, b), 1 + Vector3.Dot(a, b)));
}
static Quaternion Basis(Vector3 along, Vector3 across) {
    var x = Vector3.Normalize(along); var z = Vector3.Normalize(Vector3.Cross(x, across)); var y = Vector3.Cross(z, x);
    return Quaternion.CreateFromRotationMatrix(new(x.X, x.Y, x.Z, 0, y.X, y.Y, y.Z, 0, z.X, z.Y, z.Z, 0, 0, 0, 0, 1));
}

// ---------------------------------------------------------------- sequences and montages

[DllImport("CUE4Parse-Natives")] static extern unsafe void nReadACLData(IntPtr tracks, FTransform* refPose, FTrackToSkeletonMap* trackMap, FTransform* atoms);

var sequences = new ConcurrentDictionary<string, Lazy<Sequence>>();
unsafe Sequence Decode(UAnimSequence a) {
    if (a.CompressedDataStructure == null) Resume(a);
    if (a.IsValidAdditive()) throw new Exception("additive sequence");
    if (a.CompressedDataStructure is not FACLCompressedAnimData acl) throw new Exception($"compressed as {a.CompressedDataStructure?.GetType().Name ?? "nothing"}");
    var rig = RigOf(a);
    using var tracks = acl.GetCompressedTracks();
    var header = tracks.GetTracksHeader();
    int samples = (int)header.NumSamples;
    var atoms = new FTransform[Math.Max(rig.Ref.Length, (int)header.NumTracks) * samples];
    fixed (FTransform* r = rig.Ref) fixed (FTrackToSkeletonMap* m = a.GetTrackMap()) fixed (FTransform* o = atoms) nReadACLData(tracks.Handle, r, m, o);
    var track = Enumerable.Range(0, rig.Ref.Length).Select(a.FindTrackForBoneIndex).ToArray();
    var rate = header.SampleRate > 0 ? header.SampleRate : FPS;
    return new Sequence(rig, header.GetIsWrapOptimized(), samples, rate, (bone, k) => {
        var t = track[bone] < 0 ? rig.Ref[bone] : atoms[track[bone] * samples + k];
        return (Q(t.Rotation), V(t.Translation));
    });
}

// CUE4Parse gives up on sequences with an AttributeCurves property, before their animation. That comes after the
// skeleton's id: strip flags (2 bytes), whether there is any (u32), and then what SerializeCompressedData3 reads.
void Resume(UAnimSequence a) {
    var data = game[a.Owner!.Name].Read();
    var g = player.Guid;
    var id = new[] { g.A, g.B, g.C, g.D }.SelectMany(BitConverter.GetBytes).ToArray();
    int at = data.AsSpan().IndexOf(id) + 16;
    if (at < 16 || BitConverter.ToInt32(data, at + 2) != 1) throw new Exception("no animation data found");
    var archive = new FAssetArchive(new FByteArchive(a.Name, data, game.Versions), a.Owner) { Position = at + 6 };
    a.BoneCompressionSettings ??= a.GetOrDefault<ResolvedObject>("BoneCompressionSettings"); // not filled in either
    typeof(UAnimSequence).GetMethod("SerializeCompressedData3", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!.Invoke(a, [archive]);
}

/// The montage played from its start through its sections until one comes round again: the times to sample it at,
/// and the frame it loops back to (0 if it just ends).
static (List<float> times, int loop) Timeline(UAnimMontage montage, float length) {
    var sections = montage.CompositeSections.Select(s => (name: s.SectionName.Text, next: s.NextSectionName.Text, start: s.LinkValue)).OrderBy(s => s.start).ToList();
    if (sections.Count == 0) sections.Add(("Default", "None", 0));
    var times = new List<float>();
    var begun = new Dictionary<string, int>();
    for (var at = sections[0]; ;) {
        begun[at.name] = times.Count;
        int i = sections.IndexOf(at);
        float end = i + 1 < sections.Count ? sections[i + 1].start : length;
        int n = Math.Max(1, (int)MathF.Round((end - at.start) * FPS));
        for (int k = 0; k < n; k++) times.Add(at.start + (end - at.start) * k / n);
        var next = sections.FirstOrDefault(s => s.name == at.next);
        if (next.name == null || begun.ContainsKey(next.name)) {
            times.Add(end - 1e-4f);
            return (times, next.name == null ? 0 : begun[next.name]);
        }
        at = next;
    }
}

Clip Bake(UAnimMontage montage) {
    var slots = montage.SlotAnimTracks.Where(t => t.AnimTrack.AnimSegments.Length > 0).ToList();
    var slot = slots.FirstOrDefault(t => t.SlotName.Text == "FullBody") ?? slots.FirstOrDefault() ?? throw new Exception("montage has no animation");
    var segments = slot.AnimTrack.AnimSegments.OrderBy(s => s.StartPos).ToArray();
    var (times, loop) = Timeline(montage, segments.Max(s => s.StartPos + s.GetLength()));
    var rotations = new Quaternion[order.Count][];
    for (int b = 0; b < order.Count; b++) rotations[b] = new Quaternion[times.Count];
    var hip = new Vector3[times.Count];
    var world = new Quaternion[order.Count];
    for (int f = 0; f < times.Count; f++) {
        var segment = segments.LastOrDefault(s => s.StartPos <= times[f] + 1e-3f) ?? segments[0];
        var key = segment.AnimReference.ResolvedObject?.GetPathName() ?? throw new Exception("animation isn't installed");
        var sequence = sequences.GetOrAdd(key, _ => new(() => Decode(segment.AnimReference.Load<UAnimSequence>() ?? throw new Exception("animation isn't installed")))).Value;
        float span = segment.AnimEndTime - segment.AnimStartTime, into = (times[f] - segment.StartPos) * segment.GetValidPlayRate();
        if (segment.LoopingCount > 1 && span > 0) into %= span;
        var rig = sequence.Rig;
        var local = sequence.At(segment.AnimStartTime + Math.Clamp(into, 0, span));
        local[0].Item2 = new(0, local[0].Item2.Y, 0); // the player's travel stays out, so it plays in place
        var (q, p) = rig.World(local);
        for (int b = 0; b < order.Count; b++) {
            int i = rig.Bones[b];
            world[b] = q[i] * Quaternion.Inverse(rig.RestQ[i]) * rig.Align[b];
            rotations[b][f] = parentIndex[b] < 0 ? world[b] : Quaternion.Inverse(world[parentIndex[b]]) * world[b];
        }
        hip[f] = (p[rig.Bones[0]] - rig.RestP[rig.Bones[0]]) * rig.Scale;
    }
    return new(times.Count - 1, loop, rotations, hip);
}

// ---------------------------------------------------------------- .emote files

// "EMOT", then u16s: version, fps, last frame, loop frame, bone count; then the hip track and each bone's, in
// `order`: u16 key count and the keys, [u16 frame, i16 values…]: x, y, z in 1/4000 m, or a quaternion in 1/32767.
byte[] Write(Clip clip) {
    var o = new BinaryWriter(new MemoryStream());
    o.Write("EMOT"u8);
    foreach (var v in new[] { 1, FPS, clip.Frames, clip.Loop, order.Count }) o.Write((ushort)v);
    var keys = Keys(clip.Hip, Vector3.Lerp, (a, b) => (a - b).Length() < 0.001f);
    o.Write((ushort)keys.Count);
    foreach (var k in keys) { o.Write((ushort)k); foreach (var x in new[] { clip.Hip[k].X, clip.Hip[k].Y, clip.Hip[k].Z }) o.Write((short)Math.Clamp(MathF.Round(x * 4000), -32767, 32767)); }
    for (int b = 0; b < order.Count; b++) {
        float close = MathF.Cos((order[b].StartsWith("skh") ? 1f : 0.3f) * MathF.PI / 360); // within 1° for fingers, 0.3° for the rest
        var track = clip.Rotations[b];
        keys = Keys(track, Quaternion.Slerp, (a, c) => MathF.Abs(Quaternion.Dot(a, c)) > close);
        o.Write((ushort)keys.Count);
        foreach (var k in keys) { o.Write((ushort)k); var q = Quaternion.Normalize(track[k]); foreach (var x in new[] { q.X, q.Y, q.Z, q.W }) o.Write((short)MathF.Round(x * 32767)); }
    }
    return ((MemoryStream)o.BaseStream).ToArray();
}
/// The frames to keep so that blending between them stays close to every frame left out.
static List<int> Keys<T>(T[] track, Func<T, T, float, T> blend, Func<T, T, bool> near) {
    var keys = new List<int> { 0 };
    bool Fits(int a, int b) { for (int i = a + 1; i < b; i++) if (!near(blend(track[a], track[b], (i - a) / (float)(b - a)), track[i])) return false; return true; }
    for (int from = 0; from < track.Length - 1;) {
        int to = from + 1;
        while (to + 1 < track.Length && to - from < 60 && Fits(from, to + 1)) to++;
        keys.Add(from = to);
    }
    if (keys.Count == 2 && near(track[keys[0]], track[keys[1]])) keys.RemoveAt(1);
    return keys;
}

// ---------------------------------------------------------------- every emote

var iconic = File.ReadAllLines(Path.Combine(AppContext.BaseDirectory, "ICONIC.txt")).Select(l => l.Trim()).Where(l => l != "").ToHashSet(StringComparer.OrdinalIgnoreCase);
var items = new ConcurrentBag<(string id, string name, FSoftObjectPath montage)>();
var failed = new ConcurrentDictionary<string, string>();
var parallel = new ParallelOptions { MaxDegreeOfParallelism = Math.Max(1, Environment.ProcessorCount / 2) };
Parallel.ForEach(game.Files.Keys.Where(k => Regex.IsMatch(k, @"/Items/Cosmetics/Dances/(.*/)?EID_[^/]*\.uasset$", RegexOptions.IgnoreCase)), parallel, path => {
    var id = Path.GetFileNameWithoutExtension(path)[4..];
    var item = game.LoadPackage(path).GetExports().First(e => e.ExportType.Contains("DanceItemDefinition"));
    var name = item.GetOrDefault<FText>("ItemName")?.Text;
    var montage = item.GetOrDefault<FSoftObjectPath>("Animation");
    if (montage.AssetPathName.IsNone) return; // poses the game fills in elsewhere
    if (only.Count == 0 || only.Contains(id) || only.Contains(name ?? "")) items.Add((id, string.IsNullOrWhiteSpace(name) ? id : name, montage));
});
Console.WriteLine($"{items.Count} emotes");

static string Slug(string s) => Regex.Replace(Regex.Replace(s.ToLowerInvariant(), @"['’!?.,]", ""), @"[^\p{L}\p{N}]+", "_").Trim('_');
var written = new ConcurrentBag<(string folder, string file)>();
long bytes = 0;
var shared = items.GroupBy(i => Slug(i.name)).Where(g => g.Count() > 1 || g.Key == "").Select(g => g.Key).ToHashSet();
Parallel.ForEach(items, parallel, item => {
    try {
        var path = item.montage.AssetPathName.Text;
        if (!game.TryLoadPackageObject<UAnimMontage>(path, out var montage)) throw new Exception(game.TryLoadPackageObject<CUE4Parse.UE4.Assets.Exports.UObject>(path, out var other) ? $"is a {other.ExportType}" : "animation isn't installed");
        var data = Write(Bake(montage));
        var slug = Slug(item.name);
        var folder = iconic.Contains(item.id) ? "fortnite" : "fortnite-local";
        // Emotes that share a name also get their id.
        var file = (shared.Contains(slug) && folder != "fortnite" ? $"{slug}_{Slug(item.id)}" : slug).Trim('_') + ".emote";
        Directory.CreateDirectory(Path.Combine(assets, "animations", folder));
        File.WriteAllBytes(Path.Combine(assets, "animations", folder, file), data);
        written.Add((folder, file));
        Interlocked.Add(ref bytes, data.Length);
    } catch (Exception e) { failed[$"{item.name} ({item.id})"] = e.GetBaseException().Message.Split('\n')[0]; }
});
Console.WriteLine($"{written.Count} written, {bytes / 1e6:0.0} MB; {failed.Count} failed");
foreach (var g in failed.GroupBy(f => Regex.Replace(f.Value, @"\S*/\S*", "…")).OrderByDescending(g => g.Count())) Console.WriteLine($"  {g.Count()} × {g.Key}: {string.Join(", ", g.Take(5).Select(f => f.Key))}");
if (only.Count == 0)
    File.WriteAllText(Path.Combine(assets, "animations", "fortnite-local", "clips.json"),
        JsonSerializer.Serialize(written.Where(w => w.folder == "fortnite-local").Select(w => $"{w.folder}/{w.file}").Order(StringComparer.Ordinal), new JsonSerializerOptions { WriteIndented = true, Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping }));
Console.WriteLine("fortnite: " + string.Join(" ", written.Where(w => w.folder == "fortnite").Select(w => w.file).Order(StringComparer.Ordinal)));

record Clip(int Frames, int Loop, Quaternion[][] Rotations, Vector3[] Hip);

/// A Fortnite skeleton: its rest pose, and how PES's bones line up with it.
class Rig {
    public int[] Parents = [], Bones = [];
    public FTransform[] Ref = [];
    public Dictionary<string, int> Names = [];
    public Quaternion[] RestQ = [], Align = [];
    public Vector3[] RestP = [];
    public float Scale;
    /// Local to world; parents come before their children. Scaling is left out.
    public (Quaternion[] q, Vector3[] p) World((Quaternion q, Vector3 p)[] local) {
        var q = new Quaternion[local.Length]; var p = new Vector3[local.Length];
        for (int i = 0; i < local.Length; i++) {
            int up = Parents[i];
            q[i] = up < 0 ? local[i].q : Quaternion.Normalize(q[up] * local[i].q);
            p[i] = up < 0 ? local[i].p : p[up] + Vector3.Transform(local[i].p, q[up]);
        }
        return (q, p);
    }
}

/// A decoded sequence, sampled at any time. One saved to wrap leaves out its last sample, the same as the first.
class Sequence(Rig rig, bool wraps, int samples, float rate, Func<int, int, (Quaternion q, Vector3 p)> sample) {
    public Rig Rig => rig;
    public (Quaternion, Vector3)[] At(float t) {
        float f = Math.Max(0, t * rate); int a = (int)f, last = samples - 1;
        int Clip(int k) => wraps ? k % samples : Math.Min(k, last);
        var local = new (Quaternion, Vector3)[rig.Ref.Length];
        for (int i = 0; i < local.Length; i++) {
            var x = sample(i, Clip(a)); var y = sample(i, Clip(a + 1));
            local[i] = (Quaternion.Slerp(x.q, y.q, f - a), Vector3.Lerp(x.p, y.p, f - a));
        }
        return local;
    }
}
