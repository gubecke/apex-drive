# APEX DRIVE — Sunset Circuit

A 3D coastal driving game with realistic vehicle physics, built with JavaScript, HTML and CSS.
It runs on PC and mobile.

**Play online:** https://gubecke.github.io/apex-drive/

![Three.js](https://img.shields.io/badge/Three.js-0.188-black) ![Rapier](https://img.shields.io/badge/Rapier-3D-orange) ![Vite](https://img.shields.io/badge/Vite-8-purple)

## Features

- **Realistic vehicle physics** with Rapier 3D: tyre grip, weight transfer, rear-wheel and all-wheel drive, handbrake drifts, counter-steer help, traction control and off-road surfaces.
- **Game modes:** Time Attack (10 gates), Free Roam and a drift score system with multiplier.
- **Garage:** 3 cars (Falcon GT, Vortex RS, Bandit 427) and 5 paints for each car.
- **Sunset island track:** start gantry, grandstands, village, mountains, sea, minimap, 4 camera views.
- **Procedural noise:** layered value noise, fBm and ridged noise shape the grass and sand colours, coastal dunes, shoreline, mountain ridges, boulders, shrubs, ocean ripples, shore foam and sky clouds.
- **Normal maps:** seamless normal maps are generated at startup from tileable noise. They add surface bumps to the asphalt, the grass and sand, the boulders, and two scrolling layers of wavelets on the ocean.
- **PC and mobile:** keyboard controls on PC, on-screen pedals and steering on touch screens, responsive layout in landscape and portrait.
- **Synthesized sound:** engine, tyres, wind, gate beeps and collisions, made with the Web Audio API.
- **Saved progress:** best lap time for each car and your settings are kept in the browser.

The site is published with GitHub Pages. Each push to `main` rebuilds the game with the workflow in `.github/workflows/deploy.yml`.

## Run it locally

```bash
npm install
npm run dev
```

Open the address shown in the terminal (default: http://localhost:3000).

To make a production build:

```bash
npm run build
npm run preview
```

## Controls

| Action | PC | Mobile |
| --- | --- | --- |
| Throttle | `W` or `↑` | GAS |
| Brake / reverse | `S` or `↓` | BRAKE |
| Steer | `A` `D` or `←` `→` | `<` `>` |
| Handbrake / drift | `Space` | DRIFT |
| Camera | `C` | Camera button |
| Reset to track | `R` | Reset button |
| Pause | `Esc` or `P` | Pause button |

## Project structure

```
index.html        page, menus and HUD markup
src/main.js       game loop, state machine, race logic, input, camera, HUD
src/vehicle.js    vehicle physics on top of Rapier raycast vehicle controller
src/car.js        car entity: body, lights, visual sync
src/carModel.js   procedural 3D car models
src/carSpecs.js   car specifications and medal targets
src/track.js      track path, gates, kerbs, start gantry
src/world.js      island terrain, sea, sky, village, lighting
src/noise.js      procedural value noise, fBm and ridged noise (JS and GLSL)
src/normalMaps.js seamless normal maps built from tileable noise
src/fx.js         tyre smoke, dust, skid marks, sparks
src/audio.js      Web Audio synthesized sound
src/styles.css    interface styles for desktop, mobile landscape and portrait
```

## Tech

- [Three.js](https://threejs.org/) for 3D rendering
- [Rapier](https://rapier.rs/) (`@dimforge/rapier3d-compat`) for physics
- [Vite](https://vite.dev/) for development and the production build
