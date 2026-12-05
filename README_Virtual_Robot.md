# BillyPath Studio · BillyDriveLib / Virtual Robot notes

This document describes the browser model shipped with BillyPath Studio. The reference implementation is `BillyDriveLib.java` v2.4 in the BillyDrive project. There was no `README_Virtual_Robot.md` beside that Java source when this update was made, so this note does not claim to replace an upstream specification.

## Coordinate frames

- The field editor stores X and Y in millimeters. +X is field forward and +Y is field right. UI headings are degrees; project and log headings are radians.
- Java `resetPose()` resets the robot pose to zero. It does not place the physical robot at the selected field pose. Place the robot at the selected start pose before running the exported OpMode.
- Export subtracts the selected start position and applies the inverse start heading rotation: `localX = cos(h0) * dx - sin(h0) * dy`, `localY = sin(h0) * dx + cos(h0) * dy`, `localHeading = wrap(fieldHeading - h0)`.
- The browser model uses the Java source's FL, FR, BL, BR mecanum wheel order and field/body conversions. `stepPhysics` integrates at intervals no larger than 20 ms and continues integrating zero motor power so braking is represented.

## What the browser model means

The direct wheel-power dynamics are ported from `VRPhysics` formulas in BillyDriveLib v2.4. The browser's bounded speed-candidate rollout is a separate approximation; it is **not** an exact port of the Java `VRPlanner`. It searches a small set of speed scales, models acceleration, braking, heading tracking and fixed waits, and reports a candidate only when its rollout settles within configured tolerances without a sampled footprint collision. It does not claim a global optimum or guarantee real-world safety.

The rectangular footprint uses the BillyDriveLib source dimensions (430 × 380 mm). Collision checks include field boundaries and user no-go rectangles. The current browser rollout samples at 20 ms. Field images and game-element drawings are visual references unless separately entered as obstacle rectangles.

The browser does not connect to robot hardware. The live adapter status is unconfigured. Imported measured logs are shown as a green trace; virtual path rollout is a browser simulation. Motor logs can be replayed through the model module with their command timestamps preserved and integration split to at most 20 ms. A pose-only log is compared against a planned simulation; it is not mislabeled as a motor replay.

## Java exporter

The exporter uses methods found in the BillyDriveLib v2.4 `PathBuilder`: `named`, `corridor`, `lineTo`, `lineToPose`, `turnTo`, `splineTo`, `parallel`, `then`, `waitSeconds`, and `waitToFinish`. It constructs builders after `waitForStart`, then calls `resetPose`. Unsupported step/action types block download and show an error. Typed `hook` actions emit a TODO method for the user to implement; arbitrary text is never evaluated as Java.

`parallel(action)` starts with the preceding motion according to the library. Sequential actions use `then`. Consecutive line/curve steps are grouped; pose, turn, wait and sequential action steps are kept as boundaries. Runtime limits in the UI are used by the browser candidate model; the exporter does not invent setters for per-step constraints that the Java API does not expose.

The generated OpMode defaults to the library's existing VirtualConfig settings. A browser simulation being enabled does not mean Active mode is enabled or that hardware received the path. Review hardware mapping, start placement, odometry and action hooks before running.

## Project and telemetry files

Project JSON schema v3 stores field dimensions, image, start pose, robot footprint profile, ordered steps, obstacles, smart points and planner settings. Older v2 projects and legacy polyline/spline steps are migrated when opened. Browser autosave uses local storage; `Save project` downloads a portable JSON copy.

Telemetry JSON schema v1 requires:

```json
{
  "schemaVersion": 1,
  "sessionId": "run-unique-id",
  "pathId": "path-id",
  "source": "measured",
  "outcome": "completed",
  "frame": "field",
  "startPose": { "x": 0, "y": 0, "heading": 0 },
  "units": { "distance": "mm", "angle": "rad", "time": "s" },
  "samples": [
    { "t": 0, "x": 0, "y": 0, "heading": 0 },
    { "t": 0.02, "x": 1, "y": 0, "heading": 0, "motorPowers": [0, 0, 0, 0], "voltage": 12 }
  ]
}
```

Accepted sources are `measured`, `demo`, and `simulation`. Only completed measured sessions enter local aggregate statistics, and each session ID is counted once. Stats are local to this browser and are not a substitute for an exported or backed-up team dataset. `start-local` logs are converted to field coordinates. Small gaps (up to 200 ms) may be interpolated for comparison; larger gaps are skipped. CSV begins with `#BillyPathLog ` followed by a JSON manifest, then a header with `t_s,x_mm,y_mm,heading_rad`; optional motor columns are `motor_fl,motor_fr,motor_bl,motor_br` and optional voltage is `voltage_v`.

The example log in `examples/demo-log.json` is explicitly labeled `demo`, not measured robot data.
