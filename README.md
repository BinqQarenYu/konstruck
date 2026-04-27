# Nano Banana Build Sim (NB2)

## Overview
Nano Banana Build Sim (NB2) is a specialized application that uses Google Gemini Vision and Generation capabilities to generate time-series construction simulations from static imagery.

Users upload a base image (e.g., an empty plot of land or a partial structure). The application analyzes the scene to identify objects, structure, and depth, mapping it to a JSON schema. Users can then simulate the step-by-step construction of a building using Gemini 2.5/3.1, tracking progress through several distinct stages. They can customize the generation prompts and upload style reference images dynamically per stage.

## Core Features
1. **High-Resolution Scene Analysis:** Uses Gemini Vision to parse uploaded images into structural objects with bounding boxes.
2. **Interactive Bounding Boxes:** Maps objects to the source image, allowing users to zoom and navigate detected structures.
3. **Stage-based Construction Simulation:** Progressively generates construction phases based on strict JSON parameters from the scene analysis.
4. **Editable Stage Prompts:** Each construction stage has an editable text prompt, so users can control the AI generation direction.
5. **Style Reference Uploader:** Allows users to upload visual style references per stage for detailed styling via Gemini's `inlineData` inputs.
6. **Zoom Modal on Stages:** Click any stage image (or empty stage slot) to open a modal where you can edit the prompt, see the high-res generated render, and download images.
7. **Export Engine:** Zips all output states, image stages, prompt JSON configuration, and compresses a video replay of the sequence using an internal Blob compiler.

## Internal Architecture & Code Structure

### Tech Stack
- React 18, TypeScript, Vite.
- Tailwind CSS styling.
- **Firebase Auth** (Google Provider) & IndexedDB (`idb-keyval`) for local data persistence.
- Google Gen AI SDK (`@google/genai`) for multi-modal context passing.
- `react-zoom-pan-pinch` for image panning & bounding box visualization.
- `react-resizable-panels` for the structural UI layout.

### Key Files
- `src/App.tsx`: Main React component. Handles UI logic, state (IndexedDB syncing), multi-column layout, image processing, and stage simulation workflows.
- `src/lib/gemini.ts`: Contains the Gemini integration logic:
  - `analyzeImage()`: Prompts the model to return a structured JSON array representing structural components in a scene.
  - `generateStageImage()`: Iteratively generations each construction stage using strict context rules, previous stage outputs, and the target source objects.
  - `STAGES`: Default array of construction prompts.
- `src/lib/utils.ts`: Helper utilities. Contains `fileToBase64` for processing images, `exportVideoBlob` (a rudimentary JS canvas-to-Blob encoder for `.webm` generation), and tailwind class-name utility (`cn`).

## Constitution & Guidelines For Generation

To guarantee determinism in generation, NB2 applies strict constraints when talking to the Gemini LLM:
1. **Source of Truth Rule:** The analyzed JSON parameters passed to Gemini serve as the absolute and immutable reference.
2. **Progressive Identity Lock:** When transitioning from Stage N to Stage N+1, the background and environmental lighting MUST remain locked. This is simulated by passing the previous stage image as inlineData.
3. **Reference Reinforcement:** Users can supply a visual reference to steer the texture, color palette, or architectural style of the output structure without overwriting the plot's spatial foundation.

## Getting Started
Ensure you have a valid Firebase configuration `firebase-applet-config.json` with Google Sign-in enabled.
1. `npm install`
2. Configure `.env.example` keys to `.env` (requires `GEMINI_API_KEY`).
3. `npm run dev`

Log in using Google Auth, upload an image in the left panel, and initiate a Build Timeline.
