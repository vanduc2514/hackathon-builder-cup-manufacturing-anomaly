# AR machine models

The technician app anchors a real 3D model on the camera feed when the Live Copilot is running.
Assets come from [Poly Haven](https://polyhaven.com/) and are released under **CC0 1.0**
(public domain): free to use, modify and redistribute, no attribution required. They are credited
here as a courtesy.

| Folder | Source | Used for |
|---|---|---|
| `drill_press_01/` | [Poly Haven — Drill Press 01](https://polyhaven.com/a/drill_press_01) | CNC / tooling incidents (`CNC-02`, cutting-insert wear) |
| `modular_industrial_pipes_01/` | [Poly Haven — Modular Industrial Pipes 01](https://polyhaven.com/a/modular_industrial_pipes_01) | Moulding / dryer incidents (`IM-05`, short fill, desiccant saturation) |

Each folder keeps the 1k glTF bundle exactly as published (`*.gltf`, `*.bin`, `textures/`).
The app maps the incident machine to a model (`arModelFor()` in `ArCameraView.tsx`), normalises it
to a 62 % viewport height, highlights the faulty component with a pulsing ring and an incident
label, and composites camera + model into the JPEG frames sent to Gemini Live. If an asset cannot
be loaded, a procedural drill-press stand-in is drawn instead.
