# Video assets

The Ertiga uses two supplied clips: the green-screen WebM is keyed out and layered over the hero headline, and the MP4 is used in the video gallery. The Suzuki Swift uses the green-screen MP4 in the hero and the separate supplied MP4 in the video gallery.

- `ertiga-driving.mp4`
- `ertiga-running-cutout.webm`
- `swift-hero-cutout.mp4`
- `swift-gallery-faststart.mp4 (web playback copy; original retained as swift-gallery.mp4)`

The hero cutout videos start muted, loop, and play inline over the “Book. Drive. Explore.” headline. Gallery clips open with playback controls. The two available models are shown in the hero and rental form.

For a local preview, run `powershell -ExecutionPolicy Bypass -File .\serve.ps1` from the project folder and open `http://127.0.0.1:8765/`.
