# Hough Transform Demo

An interactive, neon-lit exploration of how scattered edge points become lines.

This project turns the Hough Transform into something you can feel: points bloom into sinusoidal curves, curves collide into bright peaks, and peaks return as detected geometry in image space. It is half math demo, half visual instrument.

## What This Project Is

This is a React + Vite app with two connected experiences:

1. **Visualizer**: place points manually or load presets, then watch the Hough Transform build line candidates in parameter space.
2. **Demo**: a lane-detection style walkthrough showing edge extraction, line detection, and an extension into circle detection.

The app is designed to make the transform legible, animated, and visually satisfying instead of abstract.

## Why It Feels Good

- Click in image space and each point becomes a glowing curve in $(\rho, \theta)$ space.
- Local maxima pulse in the accumulator heatmap when enough votes agree on a line.
- Detected lines animate back onto the original canvas instead of appearing instantly.
- The second mode reframes the same idea as a compact computer vision pipeline.

## Features

- Interactive image-space canvas for placing edge points
- Animated parameter-space curves for each selected point
- Accumulator heatmap for vote density
- Peak detection with threshold control and non-maximum suppression
- Presets for collinear points, two crossing lines, and a noisy star pattern
- Random point injection for live demos
- Keyboard shortcuts for mode switching and clearing
- Lane-detection style example with adjustable threshold
- Optional circle detection panel to show how the idea extends beyond lines

## Modes

### 1. Visualizer

The visualizer is the heart of the project.

- Click on the left canvas to place edge points.
- Watch each point trace a sinusoid in parameter space.
- Raise or lower the **Vote threshold** to control which peaks count as real lines.
- Use **Point preset** to instantly load structured examples.
- Toggle **Parameter curves** if you want a cleaner peak-and-line view.
- Hit **Add random point** to keep the transform evolving.
- Press **C** to clear everything.

Available presets:

- `Manual (click to place)`
- `Collinear set (5 points)`
- `Two lines (10 points)`
- `Star pattern (noisy)`

### 2. Demo

The demo mode compresses the idea into a mini vision pipeline:

1. A synthetic road scene is rendered.
2. Edge detection extracts strong contours.
3. Hough line voting reveals likely lane boundaries.
4. The same logic expands into circle detection with a 3D accumulator `$(a, b, r)$`.

Use the slider to change the minimum vote count and see how a lower threshold admits noisy false positives while a higher threshold keeps only the strongest lines.

## Controls

### Global

- `1` switches to **Visualizer**
- `2` switches to **Demo**
- `Fullscreen` expands the whole experience

### Visualizer

- Click canvas to add a point
- `C` clears all points and detections
- Threshold slider adjusts line sensitivity
- Curve toggle shows or hides sinusoidal traces

### Demo

- Threshold slider adjusts detected lane strength
- `Extend to circles` shows the circle-detection variant

## Quick Start

```bash
npm install
npm run dev
```

Then open the local Vite URL in your browser.

## Build

```bash
npm run build
npm run preview
```

## Tech Stack

- React 18
- Vite 6
- HTML Canvas for all rendering and animation

## Conceptual Flow

For a point $(x, y)$, every possible line through that point can be written as:

$$
\rho = x \cos \theta + y \sin \theta
$$

That means one image-space point maps to a full curve in parameter space. When multiple points lie on the same line, their curves intersect at the same $(\rho, \theta)$ pair. That shared intersection becomes a peak in the accumulator, and the app turns that peak back into a visible line.

## Project Structure

```text
.
|-- index.html
|-- package.json
|-- vite.config.js
`-- src
    |-- App.jsx
    `-- main.jsx
```

Most of the logic lives in `src/App.jsx`, including:

- point presets
- accumulator construction
- peak detection
- canvas drawing helpers
- the visualizer UI
- the lane demo UI

## Good Use Cases

- teaching the Hough Transform visually
- explaining accumulator voting to students or teammates
- demoing line detection during talks or interviews
- connecting abstract vision math to practical lane detection

## Script Summary

- `npm run dev` starts the dev server
- `npm run build` creates a production build
- `npm run preview` serves the production build locally

## License

No license file is currently included in this repository.