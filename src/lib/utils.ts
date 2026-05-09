import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Utility to convert file to base64
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = (error) => reject(error);
  });
}

export const exportVideoBlob = async (frames: string[], fps: number = 1): Promise<Blob> => {
  return new Promise(async (resolve) => {
    if (frames.length === 0) {
      resolve(new Blob());
      return;
    }
    
    const canvas = document.createElement('canvas');
    const firstImg = new Image();
    firstImg.src = frames[0];
    await new Promise(r => { firstImg.onload = r; });
    canvas.width = firstImg.width;
    canvas.height = firstImg.height;
    
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      resolve(new Blob());
      return;
    }
    
    // Some browsers have issues with webm media recorder missing track injection
    const stream = canvas.captureStream(30); 
    const mediaRecorder = new MediaRecorder(stream, { mimeType: 'video/webm' });
    const chunks: Blob[] = [];
    
    mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    
    mediaRecorder.onstop = () => {
      resolve(new Blob(chunks, { type: 'video/webm' }));
    };
    
    mediaRecorder.start();
    
    for (let i = 0; i < frames.length; i++) {
        const img = new Image();
        img.src = frames[i];
        await new Promise(r => { img.onload = r; });
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        await new Promise(r => setTimeout(r, 1000 / fps)); // record each frame for 1/fps seconds
    }
    
    mediaRecorder.stop();
  });
};

