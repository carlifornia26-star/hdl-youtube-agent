# Channel status

Read at 2027-01-01T23:49:30.977Z.

Written by the Channel state report workflow: hourly at :17 past the hour, or on demand. Only as current as that read time.

Pipeline uploads only. Each line compares a channel against the repository manifests. A video published to these channels by another route - a Studio upload, another lane - will not appear here, so a gap in this file can be a gap in the record rather than a gap on the channel.

One line per channel, newest upload first. `manifest` is what the repository holds; `channel last` is what the channel serves.

```
channel 1: manifest 86 entries (163 ids incl. 77 Shorts) newest 2027-01-01T16:00:00Z | channel last 15 (5 Shorts) newest 2027-01-01T16:00:45Z | NOT IN MANIFEST: none
channel 2: manifest 64 entries (126 ids incl. 62 Shorts) newest 2026-12-29T16:00:00Z | channel last 15 (7 Shorts) newest 2026-12-29T16:00:13Z | NOT IN MANIFEST: none
channel 3: manifest 72 entries (140 ids incl. 68 Shorts) newest 2026-12-31T16:00:30Z | channel last 15 (1 Shorts) newest 2027-01-01T10:31:38Z | NOT IN MANIFEST: JPoC2X17hdM(2027-01-01T10:31:38Z,private), ngyRCsfC9zU(2027-01-01T10:26:40Z,private), c8O2YH99pig(2026-12-31T05:59:26Z,public), _6sIxIfvi_M(2026-12-30T06:14:18Z,public), MM_VO11_hvg(2026-12-27T20:35:18Z,public), mCUJCnnK3-0(2026-12-27T20:18:46Z,public), mLffC9mkG0Y(2026-12-27T20:15:54Z,public), 8BE0So8ha6k(2026-12-24T09:42:15Z,public), z31dUPuhiCk(2026-12-24T08:54:17Z,public), 0rKpCioBk1Q(2026-12-17T04:06:47Z,public), FAbSEWVZ3pw(2026-12-17T04:05:57Z,private)
channel 4: manifest 63 entries (126 ids incl. 63 Shorts) newest 2026-12-30T16:00:00Z | channel last 15 (7 Shorts) newest 2026-12-31T16:00:03Z | NOT IN MANIFEST: none
```

1 channel(s) disagree with their manifest.
