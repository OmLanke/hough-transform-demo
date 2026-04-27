# Hough Transform Demo

![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?logo=javascript&logoColor=black)
![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)
![Vite](https://img.shields.io/badge/Vite-6-646CFF?logo=vite&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-%3E%3D18-339933?logo=node.js&logoColor=white)

> Interactive browser visualizer for the Hough Line Transform — place edge points, watch sinusoidal curves accumulate in parameter space, and see lines detected in real time.

---

## Table of Contents

- [What is Hough Transform Demo?](#what-is-hough-transform-demo)
- [Architecture Overview](#architecture-overview)
- [Tech Stack](#tech-stack)
- [Project Structure](#project-structure)
- [Quick Start](#quick-start)
- [Controls Reference](#controls-reference)
- [Why Canvas API over WebGL?](#why-canvas-api-over-webgl)
- [Contributing](#contributing)
- [License](#license)

---

## What is Hough Transform Demo?

Hough Transform Demo is a zero-dependency, browser-only React app that makes the Hough Line Transform algorithm tangible. Every click places an edge point that immediately casts votes into a 2-D accumulator array; the resulting sinusoidal curves animate into parameter space, peaks pulse when a threshold is crossed, and detected lines draw themselves back onto the image canvas with a glow effect.

The app ships two complementary modes: a free-form visualizer for manual exploration and a road-scene demo that runs Sobel edge detection followed by a region-of-interest–filtered Hough pass to extract lane lines from a procedurally rendered scene. Both modes share the same core accumulator logic.

It is aimed at students and engineers who want an intuitive mental model of why ρ = x·cos(θ) + y·sin(θ) works, without reading a textbook.

---

## Architecture Overview

The entire application is a single-page app; there is no backend.

```mermaid
graph TB
    subgraph Browser["Browser — SPA (port 5173)"]
        subgraph Components["React Components"]
            App["App\nroot / tab router"]
            InfoBanner["InfoBanner\nalgorithm explainer strip"]
            Visualizer["Visualizer\nmain interactive panel"]
        end

        subgraph Canvases["Canvas Layer (2D Context)"]
            IC["Image Space Canvas\n560 × 420 px"]
            PC["Parameter Space Canvas\n560 × 420 px"]
            HC["Accumulator Heatmap\nfull-width × 80 px"]
        end

        subgraph AlgoCore["Algorithm Core (plain JS)"]
            LUT["Trig LUT\nFloat64Array cos / sin × 180"]
            ACC["Accumulator Array\nUint16Array 180 × 200"]
            PEAKS["Peak Detector\nnon-maximum suppression"]
            SOBEL["Sobel Edge Filter\ngrayscale → binary edge map"]
        end
    end

    App --> InfoBanner
    App --> Visualizer
    Visualizer -->|"RAF draw loop"| IC
    Visualizer -->|"RAF draw loop"| PC
    Visualizer -->|"putImageData"| HC
    Visualizer --> ACC
    LUT -->|"vote loop"| ACC
    ACC --> PEAKS
    PEAKS -->|"back-project lines"| IC
    PEAKS -->|"peak dots"| PC
    SOBEL -->|"edge pixels"| ACC
```

---

## Tech Stack

### Application

| Layer | Technology | Version | Role |
|---|---|---|---|
| UI framework | React | 18.3 | Component tree, hooks, RAF-based animation |
| Build tool | Vite | 6.0 | Dev server, HMR, production bundle |
| Language | JavaScript (JSX) | ES2022 | All application logic |
| Rendering | Canvas 2D API | browser-native | Image, parameter-space, and heatmap rendering |

### Infrastructure

| Component | Technology | Purpose |
|---|---|---|
| Dev server | Vite (`vite`) | HMR, local serving on port 5173 |
| Production bundle | Vite (`vite build`) | Tree-shaken static assets in `dist/` |
| Preview server | Vite (`vite preview`) | Serve the production build locally |

---

## Project Structure

```
hough/
├── index.html              # Entry HTML; mounts #root; sets global box-sizing reset
├── vite.config.js          # Vite config — @vitejs/plugin-react only
├── package.json            # Dependencies: react, react-dom; devDeps: vite, plugin-react
├── public/
│   └── assets/
│       ├── road.jpg        # Reference road photograph (unused at runtime; for design reference)
│       └── old.jpg         # Earlier road image asset
└── src/
    ├── main.jsx            # ReactDOM.createRoot → renders <App /> in StrictMode
    └── App.jsx             # Entire application (single-file architecture)
                            #   ├─ Constants & palette
                            #   ├─ Trig LUT (Float64Array, module-level)
                            #   ├─ Accumulator logic: rhoToIdx, idxToRho, detectPeaks
                            #   ├─ Draw helpers: drawGlowLine, drawGlowDot, drawDetectedLine
                            #   ├─ InfoBanner component
                            #   ├─ Visualizer component (3 canvases, RAF animations)
                            #   ├─ drawRoadScene (procedural road for lane-detection demo)
                            #   ├─ detectLinesFromEdges (ROI-filtered Hough pass)
                            #   ├─ drawHoughLine (back-projection helper)
                            #   └─ applySobelEdges (Sobel 3×3 kernel, grayscale→binary)
```

---

## Quick Start

### Prerequisites

| Tool | Min Version | Install |
|---|---|---|
| Node.js | 18 | https://nodejs.org |
| npm | 9 | bundled with Node.js |

### Steps

1. Clone the repository.

   ```bash
   git clone https://github.com/OmLanke/hough-transform-demo.git
   cd hough-transform-demo
   ```

2. Install dependencies.

   ```bash
   npm install
   ```

3. Start the development server.

   ```bash
   npm run dev
   ```

4. Open your browser at `http://localhost:5173`.

5. *(Optional)* Build a production bundle.

   ```bash
   npm run build        # outputs to dist/
   npm run preview      # serves dist/ locally
   ```

---

## Controls Reference

| Control | Type | Description |
|---|---|---|
| Click on Image Space canvas | Mouse | Place an edge point; immediately votes into accumulator |
| Vote threshold slider | Range 1–15 | Minimum vote count for a peak to register as a detected line |
| Point preset dropdown | Select | Load `collinear` (5 pts), `twolines` (10 pts), or `star` (noisy, ~25 pts) |
| Parameter curves toggle | Button | Show or hide sinusoidal curves in parameter space |
| Add random point | Button | Inject one random edge point for live demos |
| Clear All / `C` key | Button / keyboard | Reset all points, accumulator, and canvases |

### Presets

| Preset | Points | What it shows |
|---|---|---|
| Collinear set | 5 | Five colinear points → single sharp peak |
| Two lines | 10 | Two crossing lines → two distinct peaks |
| Star (noisy) | ~25 | Three line directions with Gaussian jitter; tests NMS robustness |

---

## Why Canvas API over WebGL?

1. **No shader boilerplate.** The accumulator loop is CPU-side JavaScript; there is no GPU data-path to manage.
2. **`putImageData` is sufficient.** The heatmap is 180 × 200 cells rendered once per interaction, well within what `putImageData` handles at 60 fps.
3. **Debuggability.** A `Uint16Array` accumulator is trivially inspectable in DevTools; a WebGL texture is not.
4. **Zero build complexity.** Adding a WebGL context would require either raw GLSL strings or a library (three.js, twgl), neither of which is warranted for a 2-D educational tool.
5. **Portability.** Canvas 2D is available everywhere including iOS Safari; WebGL2 still has edge-case gaps on older mobile hardware.

---

## Contributing

1. Fork the repository and create a feature branch from `main`.

   ```bash
   git checkout -b feat/your-feature
   ```

2. Make your changes. All application logic lives in `src/App.jsx`; keep the single-file structure unless the change is substantial.

3. Run the dev server and verify the three canvases all render correctly with each preset.

4. Open a pull request against `main` with a clear description of what changed and why.

**Code style:** vanilla ES2022, no TypeScript, no CSS-in-JS libraries, inline styles only (matching the existing pattern). Keep component count low; prefer hooks and refs over new files.

---

## License

MIT

No license file is currently included in this repository.