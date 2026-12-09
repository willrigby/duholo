# Duholo

A hologram-style 3D viewer for foldable phones such as the iPhone Duo. Open the phone like a laptop, with the fold running left to right, and a model stands on a dotted stage that spans both halves. Each half is drawn from your eye's position (generalised off-axis projection), so the model looks like it sits in the corner of the fold.

- Eye tracking with the front camera (MediaPipe Face Landmarker, runs on the phone), or drag with a finger
- Built-in models: Pip the robot, Knot, Crystal
- Open your own STL (binary or text), 3MF, GLB or zipped glTF file
- Browse (Models › Browse): search popular downloadable models on Sketchfab, fetch your own Hyper3D Rodin models, and links to Printables, Thingiverse, MakerWorld and NASA. Downloads are kept on the phone only (IndexedDB) with their author and licence; tokens are typed on the phone and stored in localStorage, never in this repo
- "Copy diagnostics" in Settings for troubleshooting

Live: https://willrigby.github.io/duholo/
