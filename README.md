# BillyPath Studio

React + Vite FTC path editor built around the `BillyDriveLib` v2.4 source in the BillyDrive project.

## Run locally

Requires Node.js 20 or newer.

```bash
npm install
npm run dev
```

## Editor

- Set a robot start pose, add line, arc, cubic Bezier, turn, wait or typed action steps, and edit their coordinates in millimeters.
- Add draggable Smart Points and rectangular no-go zones, then use **Auto create path** to route through them. The route helper is a bounded grid search with curve selection and footprint checking; it does not claim a global optimum.
- Use the canvas wheel to zoom, the Pan field tool to move the view, and **Fit** to reset the camera. Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z undo and redo editor changes.
- Save/open portable `.billypath.json` files. Schema v3 projects autosave in this browser, and older v2/polyline/spline projects migrate on open.
- Import JSON telemetry or CSV with a `#BillyPathLog {manifest}` first line. Measured pose logs render green; motor commands are replayed by the browser model; synthetic/demo logs use a different trace color. Export completed measured-session aggregates as JSON from the inspector.
- Preview the path in 2D/3D and scrub simulation time. Simulation runs in a worker so path planning does not block the canvas.

## Java export

The generator targets methods confirmed in `BillyDriveLib.PathBuilder`: `lineTo`, `lineToPose`, `splineTo`, `turnTo`, `parallel`, `then`, `waitSeconds`, and `waitToFinish`. It exports a `LinearOpMode`, builds paths after `waitForStart()`, uses a `try/finally` to close the drive, and converts field coordinates into the selected start-local frame. Unsupported actions or step types block download. Hook actions produce TODO methods; custom action text is never evaluated.

`drive.resetPose()` sets the library pose to zero. Put the physical robot at the selected start pose before running generated code. The generated code keeps the library's default VirtualConfig on and in Shadow (`ENABLED=true`, `SHADOW_ONLY=true`). The browser does not connect to robot hardware.

## Virtual Robot limits

The direct motor-power physics formulas are ported from `VRPhysics` in BillyDriveLib v2.4 and integrate at no more than 20 ms. The browser's bounded speed-candidate rollout is a separate approximation, not a port of the Java `VRPlanner`. Collision checks use the 430 × 380 mm robot footprint, field boundaries and entered rectangles; they do not guarantee that a real robot will avoid obstacles.

See [README_Virtual_Robot.md](README_Virtual_Robot.md) for coordinate frames, telemetry schemas, CSV format, exporter details and model limitations. `examples/demo-project.billypath.json` and `examples/demo-log.json` are synthetic examples; the log is labeled `demo`, not measured robot data.

## Verify

```bash
npm test
npm run build
```
