# Fortnite emotes

Converts the emotes in a Fortnite install to `.emote` clips on PES's skeleton, for the Animation tab. It only reads
the game's files.

    dotnet run -c Release -- "G:/Games/Fortnite/FortniteGame/Content/Paks" mappings.usmap ../../assets [names or ids…]

It writes the emotes listed in `ICONIC.txt` (by id) to `assets/animations/fortnite`, which is in the repository, and all the
others to `assets/animations/fortnite-local` with a `clips.json`. That folder is gitignored: the viewer lists it
as "Fortnite (this computer)" when it runs on localhost. After changing `ICONIC.txt`, also update the "Fortnite" list in
`assets/animations/clips.json` by hand. With names, only those emotes are converted and the local `clips.json` is left alone.

**Needs:** the .NET 10 SDK; [CUE4Parse](https://github.com/FabianFG/CUE4Parse) (from NuGet, with its own ACL and Oodle
decompression); and a `.usmap` of the exact game build, which uedb.dev lists. No keys: the emotes' paks aren't encrypted. The
`pakchunk10xx` ones are, and are left out.

**Last run:** build 44.10 (CL 61568780), December 2026. Of 2,024 emotes with an animation, 1,806 converted (92 MB) in about 12
seconds. The others aren't
in the install: their data is in `pakchunk100iad`, which comes with only an index (`.uondemandtoc`), and no launcher option downloads it.
The game fetches each one when it's needed, such as when it's previewed in the shop, and keeps it for a while in
`%LOCALAPPDATA%/FortniteGame/Saved/PersistentDownloadDir/IoStore/InstallCache`. The extractor reads that too (`Cache.cs`), so to
get a missing emote, preview it in the game and run this again. Squat Kick (`EasternBloc`) came from there.

133 others, including Get Griddy, Orange Justice, Zany and Twist, came from "All Fortnite emotes in one model" parts 1 and 2 for
Source Filmmaker (Workshop item 2189312269 and its sequel), with `sfm/sfm.py`. They're on Fortnite's own skeleton and match the
game's: on 168 emotes both have, none used to fit it, bones land 0.35° apart, and Squat Kick came out the same as from the game's
cache. The older animations lost the motion of the three lowest spine bones, so it's worked out from the `ik_hand` bones.
`sfm/names.txt` says which animations make up each emote. Loop points are a guess where the addon has no separate intro and loop.
Flake Shake, Go Cat Go and Venom Unleashed are left out, since their `ik_hand` bones don't follow the hands.

Breezy came from "[wOS] The Ultimate Animation Pack" for Garry's Mod (Workshop item 3539161114), with `gmod/gmod.py`. That pack
has 290 emotes on Valve's skeleton, which are close to the game's but not exact, mostly in the fingers.

If the extractor ever finds one of these in the game, its version has the same file name and should replace it.

## How it reads the game

- **Items:** `BRCosmetics/Content/Athena/Items/Cosmetics/Dances/EID_*` give the name and `Animation`, a montage (the medium
  male one).
- **Montage:** its sections play from the start, following each one's next section until one comes round again. That
  one's first frame is the clip's `loop`, so an intro plays once.
- **Two workarounds for CUE4Parse 1.2.2.202612:** container headers of version 7 (`Game.cs`), and sequences with an `AttributeCurves`
  property (`Resume` in `Program.cs`), which it stops reading before the animation. A newer version may need neither.

## How it lines up the skeletons

- Axes: Fortnite's (x, y, z) is PES's (x, z, y), and a quaternion (x, y, z, w) becomes (−x, −z, −y, w).
- Each PES bone takes the turn its Fortnite bone makes from Fortnite's rest pose, after a fixed turn from PES's
  rest direction to Fortnite's. Limbs align along their length, hands by fingers and knuckles, fingers along their
  length (a fingertip along its bone's own axis, as no joint follows it). The trunk, shoulders and feet keep PES's rest.
- Fingers match joint for joint, except the bones inside the palm (`mata`), which turn with the hand. PES's start
  further down it and fan out more, so lining those up too squeezed the knuckles from 6.7 cm across to 3.
- The thumb is also rolled to bend about the same axis as in PES's own hand poses (`thumbHinge`).
- `sk_belly` follows `spine_03`, `sk_chest` `spine_05` and `sk_neck` `neck_01`.
- The hip's movement is scaled by leg length. ROOT's travel across the ground is left out.
- Checked on Face Palm and Salute: limbs point within 0.6° of Fortnite's, and in Floss the finger joints within 3.5°. PES's wider shoulders and smaller head put hands
  a few centimeters off where they'd touch the head.

**Not included:** props, faces, sounds, and the female and other body versions. Only the feet are kept out of the floor, so hands can sink
a few centimeters in handstands (Breakin').

The `.emote` layout is described at `Write` in `Program.cs` and `parseEmote` in `js/animation/clip.js`.
