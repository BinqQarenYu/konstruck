import { GoogleGenAI, Type } from "@google/genai";

function getGenAIClient() {
  return new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
}

export interface Point2D {
  x: number;
  y: number;
}

export interface ObjectInference {
  id: string;
  name: string;
  color: string;
  description: string;
  locationX: number;
  locationY: number;
  ratioToWhole: number;
  approximateDimension: string;
  orientationToVanishingPoint: string;
  objectOrientation: string;
  confidenceScore: number;
  hiddenElements: string;
  inferredMaterial: string;
  boundingBox?: { ymin: number; xmin: number; ymax: number; xmax: number };
  replacementImageBase64?: string;
  replacementImageMime?: string;
  polygon?: Point2D[];
  parentId?: string | null;
}

export interface ImageReport {
  timestamp: string;
  location: string;
  objects: ObjectInference[];
}

export async function analyzeImage(base64Image: string, mimeType: string, modelName: string = "gemini-2.5-flash"): Promise<ImageReport> {
  const ai = getGenAIClient();
  const response = await ai.models.generateContent({
    model: modelName,
    contents: [
      {
        inlineData: {
          data: base64Image,
          mimeType: mimeType
        }
      },
      "Analyze this image at the highest possible resolution. Detect all objects possible. Perform a highly granular, piece-by-piece architectural and interior deconstruction. Establish relationships between objects by identifying sub-components and assigning them a 'parentId' matching the main object's ID. Break down walls into individual segments. Break down windows individually framing and panes. Break down furniture. Include floor segments, roof panels, structural beams, and exterior cladding as separate entities. For each entity, determine its hierarchical relationship: if it is part of a larger structure, provide the parent object's ID in 'parentId'. If it is a top-level object, 'parentId' should be null. Provide detailed properties: exact location, dimension ratio, relative orientations, and confidence score. Crucially, extend the object detection to infer and describe hidden or occluded elements based on context, object type, and proximity to other objects. For objects like walls, infer their unseen sides and structure (e.g., 'farside of wall', 'wall frame'). For objects like chairs, infer unseen parts (e.g., 'underside', 'back frame'). Detail these hidden parts and their properties in 'hiddenElements', deduce the material, and trace the exact outline of each object as a precise 2D polygon traversing its vertices."
    ],
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          objects: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                id: { type: Type.STRING, description: "Unique identifier, e.g., obj-001" },
                name: { type: Type.STRING, description: "Name of the object" },
                description: { type: Type.STRING, description: "Detailed textual description of the object" },
                color: { type: Type.STRING, description: "Prominent color" },
                locationX: { type: Type.NUMBER, description: "Approximate X coordinate percentage (0-100)" },
                locationY: { type: Type.NUMBER, description: "Approximate Y coordinate percentage (0-100)" },
                ratioToWhole: { type: Type.NUMBER, description: "Estimated ratio of the object to the whole image size (0-1)" },
                approximateDimension: { type: Type.STRING, description: "E.g., 2m x 1m x 1m" },
                orientationToVanishingPoint: { type: Type.STRING, description: "Orientation relative to vanishing point" },
                objectOrientation: { type: Type.STRING, description: "Pitch, yaw, roll approximate" },
                confidenceScore: { type: Type.NUMBER, description: "Confidence score 0.0 to 1.0" },
                hiddenElements: { type: Type.STRING, description: "Inferred hidden or occluded elements based on context, object type, and proximity. E.g., for walls infer 'farside of wall' or 'wall frame', for chairs infer 'underside' or 'back frame'." },
                inferredMaterial: { type: Type.STRING, description: "Inferred material (wood, metal, brick, etc) with reasoning" },
                parentId: { type: Type.STRING, nullable: true, description: "ID of the parent object if this is a sub-component. Null if it is a top-level object." },
                polygon: { 
                  type: Type.ARRAY, 
                  description: "A tight polygon outlining the object, given as an array of normalized 2D points (0.0 to 1.0)",
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      x: { type: Type.NUMBER, description: "X coordinate (0-1)" },
                      y: { type: Type.NUMBER, description: "Y coordinate (0-1)" }
                    },
                    required: ["x", "y"]
                  }
                }
              },
              required: ["id", "name", "description", "color", "locationX", "locationY", "ratioToWhole", "approximateDimension", "orientationToVanishingPoint", "objectOrientation", "confidenceScore", "hiddenElements", "inferredMaterial", "polygon"]
            }
          }
        },
        required: ["objects"]
      }
    }
  });

  const text = response.text || "{}";
  const data = JSON.parse(text);
  
  return {
    timestamp: new Date().toISOString(),
    location: "Location data stripped (Mocked for privacy)",
    objects: data.objects || [],
  };
}

export async function generateRevisedImage(base64Image: string, mimeType: string, report: ImageReport, aspectRatio: string = "1:1"): Promise<string | null> {
  const ai = getGenAIClient();
  const customPrompt = "You are a professional architectural renderer editing this image based on user refinements. Here is a definitive list of the edited objects to place in the scene, modifying the original layout: " + JSON.stringify(report.objects) + ". Please render the revised scene seamlessly.";
  
  const parts: any[] = [
    { inlineData: { data: base64Image, mimeType: mimeType } }
  ];

  for (const obj of report.objects) {
    if (obj.replacementImageBase64 && obj.replacementImageMime) {
      parts.push({ text: `Texture/Image replacement for object ID ${obj.id} (${obj.name}):` });
      parts.push({
        inlineData: { data: obj.replacementImageBase64, mimeType: obj.replacementImageMime }
      });
    }
  }

  parts.push({ text: customPrompt });

  const response = await ai.models.generateContent({
    model: "gemini-2.5-flash-image",
    contents: {
      parts: parts
    },
    config: {
      imageConfig: {
        aspectRatio: aspectRatio,
        imageSize: "1K"
      }
    }
  });

  if (response.candidates && response.candidates[0]?.content?.parts) {
    for (const part of response.candidates[0].content.parts) {
      if (part.inlineData) {
         return `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`;
      }
    }
  }
  return null;
}

export interface SearchAlternative {
  title: string;
  link: string;
  snippet: string;
  price?: string;
  imageUrl?: string;
}

export async function searchAlternatives(objectName: string, material: string): Promise<SearchAlternative[]> {
  const ai = getGenAIClient();
  const prompt = `Find 3 alternative real products or options for a "${objectName}" made of "${material}". 
Return a JSON array of objects with the exact structure:
[{"title": "Product Title", "link": "URL to buy or view the product", "snippet": "Short description of the product", "price": "Estimated price or range if available", "imageUrl": "URL to image if available"}]
You must use your search capabilities to find real, current products online. Return ONLY the raw JSON array.`;

  const response = await ai.models.generateContent({
    model: "gemini-3.1-flash-preview",
    contents: prompt,
    config: {
      tools: [{ googleSearch: {} }],
      responseMimeType: "application/json",
    }
  });

  try {
    const text = response.text || "[]";
    return JSON.parse(text) as SearchAlternative[];
  } catch (error) {
    console.error("Failed to parse search alternatives", error);
    return [];
  }
}

export async function generateVeoVideoTransition(
  startImageBase64: string,
  startMimeType: string,
  endImageBase64: string,
  endMimeType: string,
  prompt: string
): Promise<string | null> {
  const ai = getGenAIClient();
  let operation = await ai.models.generateVideos({
    model: 'veo-3.1-lite-generate-preview',
    prompt: prompt,
    image: {
      imageBytes: startImageBase64,
      mimeType: startMimeType,
    },
    config: {
      numberOfVideos: 1,
      resolution: '720p',
      lastFrame: {
        imageBytes: endImageBase64,
        mimeType: endMimeType,
      },
      aspectRatio: '16:9'
    }
  });

  while (!operation.done) {
    await new Promise(resolve => setTimeout(resolve, 10000));
    operation = await ai.operations.getVideosOperation({operation: operation});
  }

  const downloadLink = operation.response?.generatedVideos?.[0]?.video?.uri;
  if (!downloadLink) return null;

  const response = await fetch(downloadLink, {
    method: 'GET',
    headers: {
      'x-goog-api-key': process.env.GEMINI_API_KEY as string,
    },
  });

  const blob = await response.blob();
  return URL.createObjectURL(blob);
}
export const STAGES = [
  "Background and environment only (all scene objects removed)",
  "Base and foundation construction",
  "Wall framing and structural studs",
  "Stairway and loft structural framing",
  "Roof structural framing and trusses",
  "Finished exterior and interior walls",
  "Finished loft area flooring and railings",
  "Finished roof and shingling",
  "Interior furniture and exterior landscaping completed"
];

export async function generateStageImage(
  originalBase64: string, 
  originalMime: string, 
  objectsJson: string, 
  stageDesc: string,
  previousStageBase64?: string,
  previousStageMime?: string,
  referenceImageBase64?: string,
  referenceImageMime?: string,
  aspectRatio: string = "1:1"
): Promise<string | null> {
  const ai = getGenAIClient();
  let customPrompt = `Time-series simulated construction. We are generating the transitional flow to stage: "${stageDesc}". 
Rule 1: The original target image and the JSON table parameters (${objectsJson}) are the ABSOLUTE SOURCE OF TRUTH and IMMUTABLE REFERENCE. To avoid hallucination, actively reference this JSON table structure and do not build anything that is not in the JSON.
Rule 2: You must create a simulated construction scene showing the active process. Include construction workers, machine tools, scaffolding, and cranes suitable for this stage.
Rule 3: Keep the background and perspective strictly identical to the original image. Only add the components for this stage being built.`;

  if (referenceImageBase64) {
    customPrompt += `\nRule 4: You have been provided a visual style/concept Reference Image. Ensure that you apply its texture, material, style, and architectural characteristics strongly to the structure in this stage.`;
  }
  
  const parts: any[] = [];
  
  parts.push({ text: "Original Target Image (Immutable Reference):" });
  parts.push({ inlineData: { data: originalBase64, mimeType: originalMime } });

  if (previousStageBase64 && previousStageMime) {
    parts.push({ text: "Previous Stage Image (Start of current flow):" });
    parts.push({ inlineData: { data: previousStageBase64, mimeType: previousStageMime } });
  }

  if (referenceImageBase64 && referenceImageMime) {
    parts.push({ text: "Visual Style Concept Reference Image:" });
    parts.push({ inlineData: { data: referenceImageBase64, mimeType: referenceImageMime } });
  }

  try {
    const objects = JSON.parse(objectsJson);
    for (const obj of objects) {
      if (obj.replacementImageBase64 && obj.replacementImageMime) {
        parts.push({ text: `Texture/Image replacement for object ID ${obj.id} (${obj.name}):` });
        parts.push({
          inlineData: { data: obj.replacementImageBase64, mimeType: obj.replacementImageMime }
        });
      }
    }
  } catch(e) {}

  parts.push({ text: customPrompt });
  
  const response = await ai.models.generateContent({
    model: "gemini-2.5-flash-image",
    contents: {
      parts: parts
    },
    config: {
      imageConfig: { aspectRatio: aspectRatio, imageSize: "1K" }
    }
  });

  if (response.candidates && response.candidates[0]?.content?.parts) {
    for (const part of response.candidates[0].content.parts) {
      if (part.inlineData) {
         return `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`;
      }
    }
  }
  return null;
}
