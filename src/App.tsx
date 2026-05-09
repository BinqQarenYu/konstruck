import React, { useState, useRef, useEffect, useCallback } from 'react';
import JSZip from 'jszip';
import { UploadCloud, Image as ImageIcon, Wand2, Loader2, Save, Play, Layers, Settings, X, LogOut, ZoomIn, ZoomOut, Maximize, Download, Globe, Search, ExternalLink, Undo2, Redo2, Trash, ChevronLeft, ChevronRight, ChevronDown, Pause, Repeat, RotateCcw, PenTool, Video, Film } from 'lucide-react';
import { TransformWrapper, TransformComponent, ReactZoomPanPinchRef } from 'react-zoom-pan-pinch';
import { Panel, Group as PanelGroup, Separator as PanelResizeHandle } from 'react-resizable-panels';
import { Toaster, toast } from 'sonner';
import { analyzeImage, generateRevisedImage, generateStageImage, searchAlternatives, SearchAlternative, ImageReport, STAGES, generateVeoVideoTransition } from './lib/gemini';
import { fileToBase64, cn, exportVideoBlob } from './lib/utils';
import { auth, signInWithGoogle, logOut } from './lib/firebase';
import { User, onAuthStateChanged } from 'firebase/auth';
import { get, set } from 'idb-keyval';
import { Rnd } from 'react-rnd';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}
interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    (this as any).state = { hasError: false, error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }
  render() {
    if ((this as any).state.hasError) {
      return (
        <div className="p-8 text-red-500 font-mono">
          <h1 className="text-xl font-bold">Something went wrong.</h1>
          <pre className="mt-4 break-words whitespace-pre-wrap">{(this as any).state.error?.message}</pre>
          <pre className="mt-4 break-words whitespace-pre-wrap">{(this as any).state.error?.stack}</pre>
        </div>
      );
    }
    return (this as any).props.children;
  }
}

const KEYWORDS = [
  'background', 'environment', 'scene', 'objects', 'removed', 
  'base', 'foundation', 'construction', 'wall', 'framing', 
  'structural', 'studs', 'stairway', 'loft', 'roof', 'trusses', 
  'exterior', 'cladding', 'siding', 'windows', 'finished', 
  'flooring', 'railings', 'shingling', 'interior', 'furniture', 
  'landscaping', 'completed', 'built', 'installed', 'added',
  'painted', 'decorated', 'glass', 'concrete', 'wood', 'steel',
  'metal', 'brick', 'stone', 'tiles', 'paneling', 'drywall'
];

interface PromptEditorProps {
  value: string;
  onChange: (value: string) => void;
  onReset: () => void;
  defaultPrompt: string;
  rows?: number;
  className?: string;
}

const PromptEditor: React.FC<PromptEditorProps> = ({ value, onChange, onReset, defaultPrompt, rows = 3, className }) => {
  const overlayRef = useRef<HTMLDivElement>(null);
  const [isFocused, setIsFocused] = useState(false);

  const handleScroll = (e: React.UIEvent<HTMLTextAreaElement>) => {
    if (overlayRef.current) {
      overlayRef.current.scrollTop = e.currentTarget.scrollTop;
      overlayRef.current.scrollLeft = e.currentTarget.scrollLeft;
    }
  };

  const renderHighlighted = (text: string) => {
    if (!text) return null;
    const regex = new RegExp(`\\b(${KEYWORDS.join('|')})\\b`, 'gi');
    const parts = text.split(regex);
    return parts.map((part, i) => {
      if (KEYWORDS.includes(part.toLowerCase())) {
        return <span key={i} className="text-nb-accent font-semibold">{part}</span>;
      }
      return <span key={i}>{part}</span>;
    });
  };

  const isChanged = value !== defaultPrompt;

  return (
    <div className={cn("relative flex flex-col w-full bg-[#0a0a0c] rounded-md border transition-colors", isFocused ? "border-nb-accent" : "border-nb-border", className)}>
      <div className="relative w-full overflow-hidden" style={{ minHeight: `${rows * 1.5 + 1}rem` }}>
        <div 
          ref={overlayRef}
          className="absolute inset-0 p-2 text-xs leading-relaxed text-nb-text font-sans whitespace-pre-wrap break-words pointer-events-none overflow-y-auto"
          aria-hidden="true"
        >
          {renderHighlighted(value)}
          {value.endsWith('\n') && <br/>}
        </div>
        <textarea
          className="absolute inset-0 w-full h-full p-2 text-xs leading-relaxed text-transparent bg-transparent caret-nb-accent outline-none resize-none custom-scrollbar z-10"
          value={value}
          onChange={(e) => {
            if (e.target.value.length <= 400) {
              onChange(e.target.value);
            }
          }}
          onScroll={handleScroll}
          onFocus={() => setIsFocused(true)}
          onBlur={() => setIsFocused(false)}
          spellCheck={false}
        />
      </div>
      <div className="flex items-center justify-between px-2 py-1 bg-nb-panel border-t border-nb-border text-[10px] select-none rounded-b-md">
        <span className={cn("font-mono tracking-wider", value.length >= 380 ? "text-red-400 font-bold" : "text-nb-text-dim")}>
          {value.length} / 400
        </span>
        <button 
          onClick={onReset}
          disabled={!isChanged}
          className={cn(
            "flex items-center gap-1 font-bold uppercase tracking-widest transition-colors", 
            isChanged ? "text-nb-text hover:text-nb-accent" : "text-nb-text-dim/50 cursor-not-allowed"
          )}
          title="Reset to default prompt"
        >
          <RotateCcw className="w-3 h-3" /> Reset
        </button>
      </div>
    </div>
  );
};

export default function AppWrapper() {
  return (
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  );
}

function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  const [originalImage, setOriginalImage] = useState<string | null>(null);
  const [originalMime, setOriginalMime] = useState<string>('');
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [report, setReport] = useState<ImageReport | null>(null);
  
  const [revisedImage, setRevisedImage] = useState<string | null>(null);
  const [isRevising, setIsRevising] = useState(false);

  const [stages, setStages] = useState<(string | null)[]>(new Array(9).fill(null));
  const [stagePrompts, setStagePrompts] = useState<string[]>([...STAGES]);
  const [stageReferences, setStageReferences] = useState<(string | null)[]>(new Array(9).fill(null));
  const [stageVideos, setStageVideos] = useState<(string | null)[]>(new Array(9).fill(null));
  const [generatingVideoIndex, setGeneratingVideoIndex] = useState<number | null>(null);
  const [isSimulating, setIsSimulating] = useState(false);
  const [activeStageIndex, setActiveStageIndex] = useState<number>(-1);
  const [selectedStageIndex, setSelectedStageIndex] = useState<number | null>(null);
  
  const [isPlayingVideo, setIsPlayingVideo] = useState(false);
  const [videoFrameIndex, setVideoFrameIndex] = useState(0);
  const [videoFps, setVideoFps] = useState(1);
  const [isVideoPaused, setIsVideoPaused] = useState(false);
  const [isVideoLooping, setIsVideoLooping] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [veoVideoUrl, setVeoVideoUrl] = useState<string | null>(null);
  const [isGeneratingVeo, setIsGeneratingVeo] = useState(false);
  
  const [activeAlternativeSearch, setActiveAlternativeSearch] = useState<{
    objectId: string;
    objName: string;
    material: string;
    loading: boolean;
    results: SearchAlternative[];
  } | null>(null);

  const handleSearchAlternativesClick = async (objectId: string, objName: string, material: string) => {
    setActiveAlternativeSearch({ objectId, objName, material, loading: true, results: [] });
    try {
      const results = await searchAlternatives(objName, material);
      setActiveAlternativeSearch(prev => prev?.objectId === objectId ? { ...prev, loading: false, results } : prev);
    } catch (e: any) {
      console.error(e);
      toast.error(e?.message || 'Failed to perform internet research for material alternatives.');
      setActiveAlternativeSearch(prev => prev?.objectId === objectId ? { ...prev, loading: false, results: [] } : prev);
    }
  };

  const [activeTab, setActiveTab] = useState<'phase1' | 'phase2'>('phase1');
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [selectedModel, setSelectedModel] = useState('gemini-2.5-flash');
  const [outputAspectRatio, setOutputAspectRatio] = useState('1:1');
  const [hoveredObjectId, setHoveredObjectId] = useState<string | null>(null);
  const [selectedObjectId, setSelectedObjectId] = useState<string | null>(null);
  const [checkedObjectIds, setCheckedObjectIds] = useState<Set<string>>(new Set());
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());
  const [isLoaded, setIsLoaded] = useState(false);

  const [reportHistory, setReportHistory] = useState<ImageReport[]>([]);
  const [reportFuture, setReportFuture] = useState<ImageReport[]>([]);
  const historyTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  type StagesState = {
    stages: (string | null)[];
    stagePrompts: string[];
    stageReferences: (string | null)[];
    stageVideos: (string | null)[];
  };

  const [stageHistory, setStageHistory] = useState<StagesState[]>([]);
  const [stageFuture, setStageFuture] = useState<StagesState[]>([]);
  const stageHistoryTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const getCurrentStagesState = (): StagesState => ({
    stages,
    stagePrompts,
    stageReferences,
    stageVideos
  });

  const saveStageHistory = () => {
    if (!stageHistoryTimeoutRef.current) {
        setStageHistory(prev => [...prev, getCurrentStagesState()]);
        setStageFuture([]);
    } else {
        clearTimeout(stageHistoryTimeoutRef.current);
    }
    stageHistoryTimeoutRef.current = setTimeout(() => {
        stageHistoryTimeoutRef.current = null;
    }, 500);
  };

  const handleStageUndo = () => {
    if (stageHistory.length === 0) return;
    if (stageHistoryTimeoutRef.current) {
        clearTimeout(stageHistoryTimeoutRef.current);
        stageHistoryTimeoutRef.current = null;
    }
    const previous = stageHistory[stageHistory.length - 1];
    setStageFuture(prev => [getCurrentStagesState(), ...prev]);
    setStageHistory(prev => prev.slice(0, -1));
    setStages(previous.stages);
    setStagePrompts(previous.stagePrompts);
    setStageReferences(previous.stageReferences);
    setStageVideos(previous.stageVideos);
  };

  const handleStageRedo = () => {
    if (stageFuture.length === 0) return;
    if (stageHistoryTimeoutRef.current) {
        clearTimeout(stageHistoryTimeoutRef.current);
        stageHistoryTimeoutRef.current = null;
    }
    const next = stageFuture[0];
    setStageHistory(prev => [...prev, getCurrentStagesState()]);
    setStageFuture(prev => prev.slice(1));
    setStages(next.stages);
    setStagePrompts(next.stagePrompts);
    setStageReferences(next.stageReferences);
    setStageVideos(next.stageVideos);
  };

  const handleUndo = () => {
    if (!report || reportHistory.length === 0) return;
    if (historyTimeoutRef.current) {
        clearTimeout(historyTimeoutRef.current);
        historyTimeoutRef.current = null;
    }
    const previous = reportHistory[reportHistory.length - 1];
    setReportFuture(prev => [report, ...prev]);
    setReportHistory(prev => prev.slice(0, -1));
    setReport(previous);
  };

  const handleRedo = () => {
    if (!report || reportFuture.length === 0) return;
    if (historyTimeoutRef.current) {
        clearTimeout(historyTimeoutRef.current);
        historyTimeoutRef.current = null;
    }
    const next = reportFuture[0];
    setReportHistory(prev => [...prev, report]);
    setReportFuture(prev => prev.slice(1));
    setReport(next);
  };

  useEffect(() => {
    async function loadData() {
      try {
        const saved = await get('nb2-project-data');
        if (saved) {
          if (saved.originalImage) setOriginalImage(saved.originalImage);
          if (saved.originalMime) setOriginalMime(saved.originalMime);
          if (saved.report) setReport(saved.report);
          if (saved.revisedImage) setRevisedImage(saved.revisedImage);
          if (saved.stages) setStages(saved.stages);
          if (saved.stagePrompts) setStagePrompts(saved.stagePrompts);
          if (saved.stageReferences) setStageReferences(saved.stageReferences);
          if (saved.selectedModel) setSelectedModel(saved.selectedModel);
          if (saved.outputAspectRatio) setOutputAspectRatio(saved.outputAspectRatio);
        }
      } catch (err) {
        console.error('Failed to load project data', err);
      }
      setIsLoaded(true);
    }
    loadData();
  }, []);

  useEffect(() => {
    if (!isLoaded) return;
    const data = {
      originalImage,
      originalMime,
      report,
      revisedImage,
      stages,
      stagePrompts,
      stageReferences,
      selectedModel,
      outputAspectRatio
    };
    set('nb2-project-data', data).catch(err => console.error('Failed to save project data', err));
  }, [isLoaded, originalImage, originalMime, report, revisedImage, stages, stagePrompts, stageReferences, selectedModel, outputAspectRatio]);
  
  const toggleObjectCheck = (id: string) => {
    const newSet = new Set(checkedObjectIds);
    if (newSet.has(id)) {
      newSet.delete(id);
    } else {
      newSet.add(id);
    }
    setCheckedObjectIds(newSet);
  };

  const toggleCollapse = (id: string) => {
    const newSet = new Set(collapsedIds);
    if (newSet.has(id)) {
      newSet.delete(id);
    } else {
      newSet.add(id);
    }
    setCollapsedIds(newSet);
  };

  const handleGroupSelected = () => {
    if (!report || checkedObjectIds.size < 2) return;
    
    // Pick the first checked object as parent or create a generic parent?
    // Let's create a new 'Group' object and set it as parent.
    const newId = `group-${Date.now()}`;
    const newGroup: ImageReport['objects'][0] = {
      id: newId,
      name: 'Grouped Object',
      description: 'A manually grouped object',
      color: 'Mixed',
      locationX: 0,
      locationY: 0,
      ratioToWhole: 0,
      approximateDimension: 'Unknown',
      orientationToVanishingPoint: 'Unknown',
      objectOrientation: 'Mixed',
      confidenceScore: 1,
      hiddenElements: 'None',
      inferredMaterial: 'Mixed',
      parentId: null
    };

    if (!historyTimeoutRef.current) {
        setReportHistory(prev => [...prev, report]);
        setReportFuture([]);
    } else {
        clearTimeout(historyTimeoutRef.current);
    }
    historyTimeoutRef.current = setTimeout(() => {
        historyTimeoutRef.current = null;
    }, 500);

    const newObjects = [newGroup, ...report.objects.map(obj => {
      if (checkedObjectIds.has(obj.id)) {
        return { ...obj, parentId: newId };
      }
      return obj;
    })];

    setReport({ ...report, objects: newObjects });
    setCheckedObjectIds(new Set());
  };

  const handleAddObject = () => {
    if (!report) return;

    const newId = `obj-manual-${Date.now()}`;
    const newObject: ImageReport['objects'][0] = {
      id: newId,
      name: 'New Object',
      description: 'Manually added object',
      color: '#ffffff',
      locationX: 50,
      locationY: 50,
      ratioToWhole: 0.1,
      approximateDimension: '1x1',
      orientationToVanishingPoint: 'Facing Camera',
      objectOrientation: 'Upright',
      confidenceScore: 1,
      hiddenElements: 'None',
      inferredMaterial: 'Unknown',
      parentId: null
    };

    if (!historyTimeoutRef.current) {
        setReportHistory(prev => [...prev, report]);
        setReportFuture([]);
    }
    const newObjects = [newObject, ...report.objects];
    setReport({ ...report, objects: newObjects });
  };

  const handleDeleteObject = (id: string, name: string) => {
    if (!report) return;
    if (window.confirm(`Are you sure you want to delete "${name}"? This action cannot be undone.`)) {
      if (!historyTimeoutRef.current) {
          setReportHistory(prev => [...prev, report]);
          setReportFuture([]);
      }
      const newObjects = report.objects.filter(obj => obj.id !== id);
      setReport({ ...report, objects: newObjects });
    }
  };

  const flattenedObjects = React.useMemo(() => {
    if (!report?.objects) return [];
    const objMap = new Map<string, { obj: ImageReport['objects'][0], index: number, children: any[] }>();
    report.objects.forEach((obj, index) => objMap.set(obj.id, { obj, index, children: [] }));
    const roots: any[] = [];
    objMap.forEach(node => {
      // If parent exists in map, add to parent's children. Otherwise it's a root.
      if (node.obj.parentId && objMap.has(node.obj.parentId)) {
        objMap.get(node.obj.parentId)!.children.push(node);
      } else {
        roots.push(node);
      }
    });

    const flattened: { obj: ImageReport['objects'][0], index: number, depth: number, hasChildren: boolean }[] = [];
    const traverse = (node: any, depth: number) => {
      flattened.push({ obj: node.obj, index: node.index, depth, hasChildren: node.children.length > 0 });
      if (!collapsedIds.has(node.obj.id)) {
        node.children.forEach((child: any) => traverse(child, depth + 1));
      }
    };
    roots.forEach(root => traverse(root, 0));
    return flattened;
  }, [report?.objects, collapsedIds]);

  const getDisplayColor = (colorStr: string) => {
    if (!colorStr) return undefined;
    
    // Check if it's an RGB pattern like "125, 12, 0" or "r:g:b"
    const rgbMatch = colorStr.match(/^(\d{1,3})[\s:,]+(\d{1,3})[\s:,]+(\d{1,3})$/);
    if (rgbMatch) {
      return `rgb(${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]})`;
    }
    
    // If it's a known valid CSS color or hex, it will work natively in the style.
    // Otherwise it might be just text like "Beige/Light brown", so we rely on fallback or CSS parsing.
    return colorStr;
  };

  const [colWidths, setColWidths] = useState<Record<string, number>>({
    select: 40,
    id: 70,
    name: 200,
    description: 250,
    color: 140,
    location: 160,
    orientation: 150,
    material: 200,
    hidden: 200,
    conf: 70
  });

  const ResizableHeader = ({ id, title, width }: { id: string, title: string, width: number }) => {
    return (
      <th className="p-3 text-nb-text-dim border-b border-nb-border font-medium relative select-none truncate bg-nb-panel" style={{ width, minWidth: width, maxWidth: width }}>
        {title}
        <div 
          className="absolute right-0 top-0 bottom-0 w-2 cursor-col-resize hover:bg-nb-accent/50 active:bg-nb-accent z-30 touch-none flex items-center justify-center group"
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const startX = e.clientX;
            const startWidth = width;
            const onMouseMove = (moveEvent: MouseEvent) => {
              setColWidths((prev: any) => ({
                ...prev,
                [id]: Math.max(50, startWidth + (moveEvent.clientX - startX))
              }));
            };
            const onMouseUp = () => {
              window.removeEventListener('mousemove', onMouseMove);
              window.removeEventListener('mouseup', onMouseUp);
              document.body.style.cursor = 'default';
            };
            document.body.style.cursor = 'col-resize';
            window.addEventListener('mousemove', onMouseMove);
            window.addEventListener('mouseup', onMouseUp);
          }}
        >
          <div className="w-[1px] h-full bg-transparent group-hover:bg-nb-accent/50" />
        </div>
      </th>
    )
  }
  
  const fileInputRef = useRef<HTMLInputElement>(null);
  const transformRef = useRef<ReactZoomPanPinchRef>(null);
  const imageContainerRef = useRef<HTMLDivElement>(null);
  const [isDrawBoxMode, setIsDrawBoxMode] = useState(false);
  const [drawStart, setDrawStart] = useState<{x: number, y: number} | null>(null);
  const [drawCurrent, setDrawCurrent] = useState<{x: number, y: number} | null>(null);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthLoading(false);
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    let interval: ReturnType<typeof setInterval>;
    if (isPlayingVideo && !isVideoPaused) {
      const validFrames = [originalImage, ...stages.filter(s => s !== null)] as string[];
      if (validFrames.length > 0) {
        interval = setInterval(() => {
          setVideoFrameIndex((prev) => {
            if (prev >= validFrames.length - 1) {
              if (isVideoLooping) {
                return 0;
              } else {
                setIsPlayingVideo(false);
                return prev;
              }
            }
            return prev + 1;
          });
        }, 1000 / videoFps); 
      } else {
        setIsPlayingVideo(false);
      }
    }
    return () => clearInterval(interval);
  }, [isPlayingVideo, isVideoPaused, stages, originalImage, videoFps, isVideoLooping]);

  const handleLogin = async () => {
    if (isLoggingIn) return;
    setIsLoggingIn(true);
    try {
      await signInWithGoogle();
      toast.success('Successfully signed in');
    } catch (error) {
      console.error(error);
      if (error instanceof Error && error.message.includes('auth/cancelled-popup-request')) {
        // Ignore cancelled popup errors, they usually happen if the user closes it manually
      } else {
        toast.error('Failed to sign in. Please try again or check permissions.');
      }
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    try {
      await logOut();
    } catch (error) {
      console.error(error);
    }
  };

  if (authLoading) {
    return (
      <div className="flex items-center justify-center h-screen w-full bg-nb-bg text-nb-text">
        <Loader2 className="w-8 h-8 animate-spin text-nb-accent" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex flex-col items-center justify-center h-screen w-full bg-nb-bg text-nb-text font-sans">
        <div className="font-extrabold text-3xl tracking-tight flex items-center gap-2 mb-8">
          NANO<span className="text-nb-accent">BANANA</span>
        </div>
        <div className="bg-nb-panel border border-nb-border p-8 rounded-xl max-w-sm w-full text-center shadow-2xl">
          <h2 className="text-lg font-bold mb-2">Welcome</h2>
          <p className="text-sm text-nb-text-dim mb-8">Please sign in with your Google account to access the inference engine.</p>
          <button 
            onClick={handleLogin}
            disabled={isLoggingIn}
            className="w-full bg-nb-accent text-black font-bold py-3 rounded-lg flex items-center justify-center gap-2 hover:opacity-90 transition-opacity disabled:opacity-75 disabled:cursor-not-allowed"
          >
            {isLoggingIn ? <Loader2 className="w-5 h-5 animate-spin" /> : "Sign in with Google"}
          </button>
        </div>
      </div>
    );
  }

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const b64 = await fileToBase64(file);
      setOriginalImage(b64);
      setOriginalMime(file.type);
      
      // We strip the Data URI prefix for Gemini SDK if needed, 
      // but the built-in inlineData often accepts just the base64 part.
      const base64Data = b64.split(',')[1];

      setIsAnalyzing(true);
      const result = await analyzeImage(base64Data, file.type, selectedModel);
      setReport(result);
      toast.success('Image successfully analyzed');
    } catch (err: any) {
      console.error(err);
      toast.error(err?.message || 'Failed to analyze image. Ensure your AI API configuration is fully enabled.');
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleUpdateId = (oldId: string, newId: string): boolean => {
    if (!report || !newId.trim() || oldId === newId) return false;
    
    // Check if new ID already exists
    if (report.objects.some(obj => obj.id === newId)) {
        toast.warning("This ID is already in use by another object.");
        return false;
    }

    if (!historyTimeoutRef.current) {
        setReportHistory(prev => [...prev, report]);
        setReportFuture([]);
    } else {
        clearTimeout(historyTimeoutRef.current);
    }
    historyTimeoutRef.current = setTimeout(() => {
        historyTimeoutRef.current = null;
    }, 500);

    const newObjects = report.objects.map(obj => {
        const nextObj = { ...obj };
        let changed = false;
        if (nextObj.id === oldId) {
            nextObj.id = newId;
            changed = true;
        }
        // Update parentId reference across *all* objects that match the oldId
        if (nextObj.parentId === oldId) {
            nextObj.parentId = newId;
            changed = true;
        }
        return changed ? nextObj : obj;
    });

    setReport({ ...report, objects: newObjects });

    // Update checkedObjectIds if oldId was checked
    if (checkedObjectIds.has(oldId)) {
        const newChecked = new Set(checkedObjectIds);
        newChecked.delete(oldId);
        newChecked.add(newId);
        setCheckedObjectIds(newChecked);
    }

    // Update collapsedIds if oldId was collapsed
    if (collapsedIds.has(oldId)) {
        const newCollapsed = new Set(collapsedIds);
        newCollapsed.delete(oldId);
        newCollapsed.add(newId);
        setCollapsedIds(newCollapsed);
    }

    return true;
  };

  const handleUpdateFieldByObjId = (objId: string, field: string, value: any) => {
    if (!report) return;
    const index = report.objects.findIndex(o => o.id === objId);
    if (index !== -1) {
      handleUpdateField(index, field, value);
    }
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    if (!isDrawBoxMode || !selectedObjectId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    setDrawStart({ x, y });
    setDrawCurrent({ x, y });
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!drawStart) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    setDrawCurrent({ x, y });
  };

  const handlePointerUp = () => {
    if (drawStart && drawCurrent && selectedObjectId) {
      const xmin = Math.min(drawStart.x, drawCurrent.x);
      const xmax = Math.max(drawStart.x, drawCurrent.x);
      const ymin = Math.min(drawStart.y, drawCurrent.y);
      const ymax = Math.max(drawStart.y, drawCurrent.y);
      
      if (xmax - xmin > 0.01 && ymax - ymin > 0.01) {
        // Clear polygon so the bounding box takes precedence
        handleUpdateFieldByObjId(selectedObjectId, 'polygon', undefined);
        handleUpdateFieldByObjId(selectedObjectId, 'boundingBox', { xmin, ymin, xmax, ymax });
      }
    }
    setDrawStart(null);
    setDrawCurrent(null);
  };

  const handleDragStop = (objId: string, e: any, d: any) => {
    if (!imageContainerRef.current || !report) return;
    const obj = report.objects.find(o => o.id === objId);
    if (!obj) return;
    let bBox = obj.boundingBox;
    if (!bBox && obj.polygon && obj.polygon.length > 0) {
      bBox = {
        xmin: Math.min(...obj.polygon.map(p => p.x)),
        ymin: Math.min(...obj.polygon.map(p => p.y)),
        xmax: Math.max(...obj.polygon.map(p => p.x)),
        ymax: Math.max(...obj.polygon.map(p => p.y)),
      };
    }
    if (!bBox) return;
    const { width: cWidth, height: cHeight } = imageContainerRef.current.getBoundingClientRect();
    const xmin = d.x / cWidth;
    const ymin = d.y / cHeight;
    const boxWidth = bBox.xmax - bBox.xmin;
    const boxHeight = bBox.ymax - bBox.ymin;
    handleUpdateFieldByObjId(objId, 'polygon', undefined);
    handleUpdateFieldByObjId(objId, 'boundingBox', {
      xmin, ymin,
      xmax: xmin + boxWidth,
      ymax: ymin + boxHeight
    });
  };

  const handleResizeStop = (objId: string, e: any, dir: any, ref: any, delta: any, position: any) => {
    if (!imageContainerRef.current || !report) return;
    const obj = report.objects.find(o => o.id === objId);
    if (!obj) return;
    let bBox = obj.boundingBox;
    if (!bBox && obj.polygon && obj.polygon.length > 0) {
      bBox = {
        xmin: Math.min(...obj.polygon.map(p => p.x)),
        ymin: Math.min(...obj.polygon.map(p => p.y)),
        xmax: Math.max(...obj.polygon.map(p => p.x)),
        ymax: Math.max(...obj.polygon.map(p => p.y)),
      };
    }
    if (!bBox) return;
    const { width: cWidth, height: cHeight } = imageContainerRef.current.getBoundingClientRect();
    const width = parseFloat(ref.style.width) / cWidth;
    const height = parseFloat(ref.style.height) / cHeight;
    const xmin = position.x / cWidth;
    const ymin = position.y / cHeight;
    handleUpdateFieldByObjId(objId, 'polygon', undefined);
    handleUpdateFieldByObjId(objId, 'boundingBox', {
      xmin, ymin,
      xmax: xmin + width,
      ymax: ymin + height
    });
  };

  const handleUpdateField = (index: number, field: string, value: any) => {
    if (!report) return;

    if (!historyTimeoutRef.current) {
        setReportHistory(prev => [...prev, report]);
        setReportFuture([]);
    } else {
        clearTimeout(historyTimeoutRef.current);
    }

    historyTimeoutRef.current = setTimeout(() => {
        historyTimeoutRef.current = null;
    }, 500);

    const newObjects = [...report.objects];
    newObjects[index] = { ...newObjects[index], [field]: value };
    setReport({ ...report, objects: newObjects });
  };

  const handleObjectImageUpload = async (index: number, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !report) return;

    try {
      const b64 = await fileToBase64(file);
      const base64Data = b64.split(',')[1];
      
      if (historyTimeoutRef.current) {
          clearTimeout(historyTimeoutRef.current);
          historyTimeoutRef.current = null;
      }
      setReportHistory(prev => [...prev, report]);
      setReportFuture([]);

      const newObjects = [...report.objects];
      newObjects[index] = { 
        ...newObjects[index], 
        replacementImageBase64: base64Data,
        replacementImageMime: file.type
      };
      setReport({ ...report, objects: newObjects });
      toast.success('Replacement image attached successfully');
    } catch (err: any) {
      console.error(err);
      toast.error(err?.message || 'Failed to process object replacement image');
    }
  };

  const handleStageReferenceUpload = async (index: number, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const base64 = await fileToBase64(file);
      const newRefs = [...stageReferences];
      newRefs[index] = base64;
      saveStageHistory();
      setStageReferences(newRefs);
      toast.success('Stage reference image added successfully');
    } catch (err: any) {
      console.error(err);
      toast.error(err?.message || 'Failed to process stage reference image');
    }
  };

  const generateRevision = async () => {
    if (!originalImage || !report) return;
    setIsRevising(true);
    try {
      const base64Data = originalImage.split(',')[1];
      const result = await generateRevisedImage(base64Data, originalMime, report, outputAspectRatio);
      if (result) {
        setRevisedImage(result);
        setActiveTab('phase1');
        toast.success('Revised image generated and applied');
      }
    } catch (err: any) {
      console.error(err);
      toast.error(err?.message || 'Failed to generate revised structural image');
    } finally {
      setIsRevising(false);
    }
  };

  const handleDownloadImage = (dataUrl: string, filename: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleExportNB2 = async () => {
    setIsExporting(true);
    try {
      const validFrames = [originalImage, ...stages.filter(s => s !== null)] as string[];
      
      const zip = new JSZip();
      
      // Add original image
      if (originalImage) {
        const base64Data = originalImage.split(',')[1];
        zip.file('original_image.jpg', base64Data, {base64: true});
      }

      // Add stages
      const stagesFolder = zip.folder('stages');
      stages.forEach((stage, index) => {
        if (stage && stagesFolder) {
          const base64Data = stage.split(',')[1];
          stagesFolder.file(`stage_${index + 1}.jpg`, base64Data, {base64: true});
        }
      });

      // Add object JSON logic / report
      if (report) {
         zip.file('project_data.json', JSON.stringify(report, null, 2));
      }
      
      // Add Video
      if (validFrames.length > 0) {
        const videoBlob = await exportVideoBlob(validFrames, videoFps);
        if (videoBlob.size > 0) {
          zip.file('simulation_video.webm', videoBlob);
        }
      }

      const content = await zip.generateAsync({ type: 'blob' });
      const url = URL.createObjectURL(content);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'export.nb2';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (error: any) {
      console.error("Export failed", error);
      toast.error(error?.message || 'Failed to export simulation data. Please try again.');
    } finally {
      setIsExporting(false);
    }
  };

  const generateSingleStage = async (i: number) => {
    if (!originalImage || !report) return;
    setIsSimulating(true);
    setActiveStageIndex(i);
    
    // Clear the current stage
    saveStageHistory();
    setStages(prev => {
      const next = [...prev];
      next[i] = null;
      return next;
    });
    
    const base64Data = originalImage.split(',')[1];
    
    let previousBase64: string | undefined = undefined;
    let previousMime: string | undefined = undefined;

    if (i > 0 && stages[i - 1]) {
      const prevParts = stages[i - 1]!.split(',');
      if (prevParts.length === 2) {
        previousBase64 = prevParts[1];
        const mimeMatch = prevParts[0].match(/data:(.*?);/);
        if (mimeMatch) {
          previousMime = mimeMatch[1];
        }
      }
    }

    let refBase64: string | undefined = undefined;
    let refMime: string | undefined = undefined;
    if (stageReferences[i]) {
      const refParts = stageReferences[i]!.split(',');
      if (refParts.length === 2) {
        refBase64 = refParts[1];
        const mimeMatch = refParts[0].match(/data:(.*?);/);
        if (mimeMatch) refMime = mimeMatch[1];
      }
    }

    try {
      const result = await generateStageImage(
        base64Data, 
        originalMime, 
        JSON.stringify(report.objects), 
        stagePrompts[i],
        previousBase64,
        previousMime,
        refBase64,
        refMime,
        outputAspectRatio
      );
      if (result) {
        saveStageHistory();
        setStages(prev => {
          const next = [...prev];
          next[i] = result;
          return next;
        });
      }
    } catch (e: any) {
      console.error(e);
      toast.error(e?.message || `Failed to generate specific simulation stage`);
    }
    setActiveStageIndex(-1);
    setIsSimulating(false);
  };

  const startSimulation = async () => {
    if (!originalImage || !report) return;
    setIsSimulating(true);
    setActiveTab('phase2');
    
    // Clear old stages
    saveStageHistory();
    setStages(new Array(9).fill(null));
    const base64Data = originalImage.split(',')[1];
    
    let previousBase64: string | undefined = undefined;
    let previousMime: string | undefined = undefined;

    // We generate them sequentially to not overload/throttle the API limits immediately
    for (let i = 0; i < stagePrompts.length; i++) {
      setActiveStageIndex(i);
      try {
        let refBase64: string | undefined = undefined;
        let refMime: string | undefined = undefined;
        if (stageReferences[i]) {
          const refParts = stageReferences[i]!.split(',');
          if (refParts.length === 2) {
            refBase64 = refParts[1];
            const mimeMatch = refParts[0].match(/data:(.*?);/);
            if (mimeMatch) refMime = mimeMatch[1];
          }
        }
        
        const result = await generateStageImage(
          base64Data, 
          originalMime, 
          JSON.stringify(report.objects), 
          stagePrompts[i],
          previousBase64,
          previousMime,
          refBase64,
          refMime,
          outputAspectRatio
        );
        if (result) {
          saveStageHistory();
          setStages(prev => {
            const next = [...prev];
            next[i] = result;
            return next;
          });
          // Extract base64 and mime from the data URL
          const resultParts = result.split(',');
          if (resultParts.length === 2) {
            previousBase64 = resultParts[1];
            // Format: data:image/jpeg;base64... -> image/jpeg
            const mimeMatch = resultParts[0].match(/data:(.*?);/);
            if (mimeMatch) {
              previousMime = mimeMatch[1];
            }
          }
        }
      } catch (err: any) {
        console.error("Failed stage", i, err);
        toast.error(`Simulation stage ${i + 1} construction failed: ${err?.message || 'Unknown error'}`);
      }
    }
    setIsSimulating(false);
    toast.success('Simulation run complete');
  };

  const handleDownloadVideo = async () => {
    setIsExporting(true);
    try {
      const validFrames = [originalImage, ...stages.filter(s => s !== null)] as string[];
      if (validFrames.length > 0) {
        const videoBlob = await exportVideoBlob(validFrames, videoFps);
        const url = URL.createObjectURL(videoBlob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `simulation_video_fps${videoFps}.webm`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        toast.success(`Video exported at ${videoFps} FPS`);
      }
    } catch (err: any) {
      console.error('Failed to export video', err);
      toast.error(err?.message || 'Failed to export the simulated WebM video sequence');
    } finally {
      setIsExporting(false);
    }
  };

  const handleGenerateVeo = async () => {
    if (!originalImage || !originalMime || !stages[0]) {
      toast.error("You need at least an initial structure image and the first simulation stage to generate a realistic Veo video.");
      return;
    }
    try {
      setIsGeneratingVeo(true);
      toast.info("Generating cinematic construction transition using Veo (this may take up to 3-5 minutes)...", { duration: 10000 });
      
      const startBase64 = stages[0].split(',')[1];
      const startMime = stages[0].split(';')[0].replace('data:', '');
      const endBase64 = originalImage.split(',')[1];
      const endMime = originalImage.split(';')[0].replace('data:', '');
      
      const videoUrl = await generateVeoVideoTransition(
        startBase64,
        startMime,
        endBase64,
        endMime,
        "A hyperrealistic cinematic timelapse of a bare environment transforming seamlessly into the final constructed architectural building, piece by piece."
      );
      
      if (videoUrl) {
         setVeoVideoUrl(videoUrl);
         setIsPlayingVideo(true);
         toast.success("Veo Video Generated successfully!");
      } else {
         toast.error("Failed to generate Video from Veo output");
      }
    } catch(err: any) {
      console.error(err);
      toast.error(err?.message || "Failed to generate Veo Video");
    } finally {
      setIsGeneratingVeo(false);
    }
  };

  const handleGenerateStageVideo = async (i: number) => {
    const startImg = stages[i];
    const endImg = i < stages.length - 1 ? stages[i+1] : originalImage;
    const prompt = stagePrompts[i];

    if (!startImg || !endImg) {
      toast.error("Need both the start image and the end image for this stage to generate the transition video.");
      return;
    }

    try {
      setGeneratingVideoIndex(i);
      toast.info(`Generating cinematic transition video for Stage ${i+1} using Veo (3-5 mins)...`, { duration: 10000 });
      
      const startBase64 = startImg.split(',')[1];
      const startMime = startImg.split(';')[0].replace('data:', '');
      const endBase64 = endImg.split(',')[1];
      const endMime = endImg.split(';')[0].replace('data:', '');
      
      const videoUrl = await generateVeoVideoTransition(
        startBase64,
        startMime,
        endBase64,
        endMime,
        `A cinematic construction transition timelapse showing: ${prompt}`
      );
      
      if (videoUrl) {
         saveStageHistory();
         setStageVideos(prev => {
            const next = [...prev];
            next[i] = videoUrl;
            return next;
         });
         toast.success(`Stage ${i+1} Video generated successfully!`);
      } else {
         toast.error(`Failed to generate video for Stage ${i+1}`);
      }
    } catch(err: any) {
      console.error(err);
      toast.error(err?.message || `Failed to generate Veo Video for Stage ${i+1}`);
    } finally {
      setGeneratingVideoIndex(null);
    }
  };

  return (
    <div className="flex flex-col h-screen w-full bg-nb-bg text-nb-text font-sans overflow-hidden">
      <Toaster theme="dark" position="top-center" />
      {/* HEADER */}
      <header className="h-16 border-b border-nb-border flex items-center justify-between px-6 bg-nb-bg/80 backdrop-blur-md shrink-0 z-20 relative">
        <div className="font-extrabold text-lg tracking-tight flex items-center gap-2">
          NANO<span className="text-nb-accent">BANANA</span> <small className="opacity-40 font-normal">v1.0.4</small>
        </div>
        <div className="flex gap-5 items-center">
          <div className={cn(
            "flex items-center gap-2 text-[11px] px-3 py-1.5 rounded-full border uppercase tracking-wider font-semibold transition-all",
            (isAnalyzing || isRevising || isSimulating || activeAlternativeSearch?.loading) 
              ? "bg-nb-accent/20 text-nb-accent border-nb-accent/50 shadow-[0_0_10px_rgba(255,225,53,0.2)]" 
              : "bg-nb-accent/5 text-nb-text-dim border-nb-accent/10"
          )}>
            {(isAnalyzing || isRevising || isSimulating || activeAlternativeSearch?.loading) && <Loader2 className="w-3 h-3 animate-spin text-nb-accent" />}
            {isAnalyzing ? "Scanning: High Resolution" : 
             isRevising ? "Generating Revision" :
             isSimulating ? "Simulating Construction" : 
             activeAlternativeSearch?.loading ? "Searching Alternatives" : "System Ready"}
          </div>
          <button 
            onClick={() => setIsSettingsOpen(true)}
            className="text-nb-text-dim hover:text-nb-text transition-colors p-1"
            title="Settings"
          >
            <Settings className="w-5 h-5" />
          </button>
          <div className="flex items-center gap-3 pl-3 border-l border-nb-border">
            <div className="flex flex-col items-end">
              <span className="text-xs font-bold">{user.displayName || 'User'}</span>
              <span className="text-[10px] text-nb-text-dim">{user.email}</span>
            </div>
            {user.photoURL ? (
              <img src={user.photoURL} alt="User" className="w-8 h-8 rounded-full border border-nb-border" />
            ) : (
              <div className="w-8 h-8 bg-[#333] rounded-full overflow-hidden border border-nb-border flex items-center justify-center font-bold text-xs uppercase">{user.email?.[0]}</div>
            )}
            <button 
              onClick={handleLogout}
              className="text-nb-text-dim hover:text-red-400 transition-colors p-1 ml-1"
              title="Logout"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Settings Modal */}
      {isSettingsOpen && (
        <div className="absolute inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center">
          <div className="bg-nb-panel border border-nb-border w-full max-w-md rounded-xl overflow-hidden shadow-2xl flex flex-col">
            <div className="h-14 border-b border-nb-border flex justify-between items-center px-6 bg-nb-bg">
              <h2 className="text-sm font-bold uppercase tracking-widest text-nb-text">Settings</h2>
              <button onClick={() => setIsSettingsOpen(false)} className="text-nb-text-dim hover:text-nb-text transition-colors">
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <div className="p-6 space-y-6">
              <div className="space-y-2">
                <label className="text-xs font-semibold text-nb-text-dim uppercase tracking-wider">Vision Engine Model</label>
                <select 
                  value={selectedModel}
                  onChange={(e) => setSelectedModel(e.target.value)}
                  className="w-full bg-nb-bg border border-nb-border rounded px-3 py-2 text-sm text-nb-text outline-none focus:border-nb-accent transition-colors"
                >
                  <option value="gemini-3.1-flash-lite-preview">gemini-3.1-flash-lite-preview (Flash Lite)</option>
                  <option value="gemini-2.5-flash">gemini-2.5-flash</option>
                  <option value="gemini-2.5-pro">gemini-2.5-pro</option>
                  <option value="gemini-3.1-pro-preview">gemini-3.1-pro-preview</option>
                </select>
              </div>

              <div className="space-y-2">
                <label className="text-xs font-semibold text-nb-text-dim uppercase tracking-wider">Output Resolution (Aspect Ratio)</label>
                <select 
                  value={outputAspectRatio}
                  onChange={(e) => setOutputAspectRatio(e.target.value)}
                  className="w-full bg-nb-bg border border-nb-border rounded px-3 py-2 text-sm text-nb-text outline-none focus:border-nb-accent transition-colors"
                >
                  <option value="16:9">16:9 (PC / Landscape)</option>
                  <option value="9:16">9:16 (Phone / Portrait)</option>
                  <option value="1:1">1:1 (Square)</option>
                  <option value="3:4">3:4 (Standard Portrait)</option>
                  <option value="4:3">4:3 (Standard Landscape)</option>
                </select>
                <p className="text-[10px] text-nb-text-dim mt-1">Select the format for generated image textures and video output.</p>
              </div>
            </div>

            <div className="p-4 border-t border-nb-border flex justify-end gap-3 bg-nb-bg">
              <button 
                onClick={() => setIsSettingsOpen(false)}
                className="bg-transparent border border-nb-border text-nb-text hover:bg-nb-hover px-6 py-2 rounded font-bold text-xs uppercase tracking-wider transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MAIN CONTENT & FOOTER WRAPPER */}
      <PanelGroup orientation="vertical" className="flex-1 overflow-hidden">
        <Panel defaultSize={85} minSize={20} className="flex flex-col">
          {/* MAIN CONTENT GRID */}
          <main className="flex-1 overflow-hidden bg-nb-border flex flex-col">
            <PanelGroup orientation="horizontal" className="h-full w-full">
        
        {/* LEFT COLUMN: Input */}
        <Panel defaultSize={25} minSize={15} className="bg-nb-bg flex flex-col h-full overflow-hidden">
          <div className="h-12 shrink-0 flex items-center px-4 border-b border-nb-border text-xs font-semibold text-nb-text-dim uppercase tracking-wider">
            Source: Input Scan
          </div>
          <div className="p-4 flex-1 overflow-y-auto">
            {!originalImage ? (
              <div 
                className="border-2 border-dashed border-nb-border rounded-xl p-8 flex flex-col items-center justify-center text-center cursor-pointer hover:bg-nb-hover transition-colors mt-4"
                onClick={() => fileInputRef.current?.click()}
              >
                <UploadCloud className="w-10 h-10 text-nb-text-dim mb-4" />
                <p className="text-sm font-medium mb-1">Click to Scan Image</p>
                <p className="text-xs text-nb-text-dim">Highest res possible</p>
              </div>
            ) : (
              <div className="space-y-6">
                <div>
                  <div className="flex justify-between items-center mb-2">
                    <div className="text-xs text-nb-text-dim">Pan/Zoom available</div>
                    <button 
                      onClick={() => setIsDrawBoxMode(!isDrawBoxMode)}
                      className={cn("flex items-center gap-2 text-xs font-bold uppercase tracking-widest px-3 py-1.5 rounded transition-all border", 
                        isDrawBoxMode ? "bg-nb-accent text-black border-nb-accent shadow-[0_0_10px_rgba(255,225,53,0.3)]" : "bg-nb-panel text-nb-text hover:text-white border-nb-border hover:bg-nb-hover"
                      )}
                    >
                      <PenTool className="w-3 h-3" />
                      {isDrawBoxMode ? "Done Editing Boxes" : "Edit Bounding Boxes"}
                    </button>
                  </div>
                  <div className="aspect-square bg-black rounded-lg overflow-hidden border border-nb-border relative flex items-center justify-center p-2">
                    <TransformWrapper ref={transformRef} panning={{ disabled: isDrawBoxMode }}>
                      {({ zoomIn, zoomOut, resetTransform }) => (
                        <>
                          <div className="absolute right-2 bottom-2 flex flex-col gap-1 z-30 bg-black/60 p-1 rounded backdrop-blur-md border border-nb-border">
                            <button onClick={() => zoomIn()} className="w-8 h-8 flex items-center justify-center text-nb-text hover:text-nb-accent bg-nb-panel rounded transition-colors"><ZoomIn className="w-4 h-4" /></button>
                            <button onClick={() => zoomOut()} className="w-8 h-8 flex items-center justify-center text-nb-text hover:text-nb-accent bg-nb-panel rounded transition-colors"><ZoomOut className="w-4 h-4" /></button>
                            <button onClick={() => resetTransform()} className="w-8 h-8 flex items-center justify-center text-nb-text hover:text-nb-accent bg-nb-panel rounded transition-colors"><Maximize className="w-4 h-4" /></button>
                          </div>
                          <TransformComponent wrapperStyle={{ width: "100%", height: "100%" }}>
                            <div 
                              className="relative flex items-center justify-center w-full h-full"
                              onClick={() => setSelectedObjectId(null)}
                            >
                              <div 
                                ref={imageContainerRef}
                                className={cn("relative flex max-w-full max-h-full", isDrawBoxMode && selectedObjectId ? "cursor-crosshair" : "")}
                                onPointerDown={handlePointerDown}
                                onPointerMove={handlePointerMove}
                                onPointerUp={handlePointerUp}
                                onPointerCancel={handlePointerUp}
                                onPointerLeave={handlePointerUp}
                              >
                                <img src={originalImage} alt="Original" className="max-w-full max-h-full object-contain block pointer-events-none" />
                                
                                {drawStart && drawCurrent && (
                                  <div 
                                    className="absolute border-2 border-red-500 bg-red-500/30 z-[100] pointer-events-none"
                                    style={{
                                      top: `${Math.min(drawStart.y, drawCurrent.y) * 100}%`,
                                      left: `${Math.min(drawStart.x, drawCurrent.x) * 100}%`,
                                      height: `${Math.abs(drawCurrent.y - drawStart.y) * 100}%`,
                                      width: `${Math.abs(drawCurrent.x - drawStart.x) * 100}%`
                                    }}
                                  />
                                )}
                                
                                <svg className="absolute inset-0 w-full h-full pointer-events-none z-10" viewBox="0 0 100 100" preserveAspectRatio="none">
                                  {report && report.objects.map(obj => {
                                    if (!obj.polygon) return null;
                                    const isHovered = hoveredObjectId === obj.id;
                                    const isSelected = selectedObjectId === obj.id;
                                    const isActive = isHovered || isSelected;
                                    const pointsString = obj.polygon.map(p => `${p.x * 100},${p.y * 100}`).join(' ');

                                    return (
                                      <polygon
                                        key={`poly-${obj.id}`}
                                        id={`poly-${obj.id}`}
                                        points={pointsString}
                                        className={cn(
                                          "transition-all duration-200 cursor-pointer pointer-events-auto",
                                          isActive 
                                            ? "stroke-red-500 stroke-[0.5] fill-red-500/20" 
                                            : "opacity-0"
                                        )}
                                        onMouseEnter={() => setHoveredObjectId(obj.id)}
                                        onMouseLeave={() => setHoveredObjectId(null)}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setSelectedObjectId(obj.id);
                                          const row = document.getElementById(`row-${obj.id}`);
                                          if (row) {
                                            row.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                          }
                                          transformRef.current?.zoomToElement(`poly-${obj.id}`, 3, 400);
                                        }}
                                      />
                                    );
                                  })}
                                </svg>
                                
                                {report && report.objects.map(obj => {
                                  let boundingBox = obj.boundingBox;
                                  if (!boundingBox && obj.polygon && obj.polygon.length > 0) {
                                    boundingBox = {
                                      xmin: Math.min(...obj.polygon.map(p => p.x)),
                                      ymin: Math.min(...obj.polygon.map(p => p.y)),
                                      xmax: Math.max(...obj.polygon.map(p => p.x)),
                                      ymax: Math.max(...obj.polygon.map(p => p.y)),
                                    };
                                  }

                                  if (obj.polygon && !isDrawBoxMode && !obj.boundingBox) return null; // render polygon normally if not editing
                                  if (!boundingBox) return null;
                                  
                                  const isHovered = hoveredObjectId === obj.id;
                                  const isSelected = selectedObjectId === obj.id;
                                  const isActive = isHovered || isSelected;
                                  
                                  if (isDrawBoxMode && isSelected && imageContainerRef.current) {
                                    const { width: cWidth, height: cHeight } = imageContainerRef.current.getBoundingClientRect();
                                    return (
                                      <Rnd
                                        key={`bbox-edit-${obj.id}`}
                                        className="border-2 border-nb-accent bg-nb-accent/20 z-50 pointer-events-auto"
                                        bounds="parent"
                                        size={{
                                          width: (boundingBox.xmax - boundingBox.xmin) * cWidth,
                                          height: (boundingBox.ymax - boundingBox.ymin) * cHeight
                                        }}
                                        position={{
                                          x: boundingBox.xmin * cWidth,
                                          y: boundingBox.ymin * cHeight
                                        }}
                                        onDragStart={(e: any) => { e.stopPropagation(); }}
                                        onDragStop={(e: any, d: any) => handleDragStop(obj.id, e, d)}
                                        onResizeStart={(e: any) => { e.stopPropagation(); }}
                                        onResizeStop={(e: any, dir: any, ref: any, delta: any, position: any) => handleResizeStop(obj.id, e, dir, ref, delta, position)}
                                        onMouseEnter={() => setHoveredObjectId(obj.id)}
                                      >
                                        <div className="absolute -top-6 left-0 bg-nb-accent text-black text-[10px] font-bold px-2 py-0.5 whitespace-nowrap rounded-t pointer-events-none">
                                          {obj.name}
                                        </div>
                                      </Rnd>
                                    );
                                  }
                                  
                                  const top = `${boundingBox.ymin * 100}%`;
                                  const left = `${boundingBox.xmin * 100}%`;
                                  const height = `${(boundingBox.ymax - boundingBox.ymin) * 100}%`;
                                  const width = `${(boundingBox.xmax - boundingBox.xmin) * 100}%`;
                                  
                                  return (
                                    <div 
                                      key={`bbox-${obj.id}`}
                                      id={`bbox-${obj.id}`}
                                      className={cn(
                                        "absolute transition-all duration-200 cursor-pointer pointer-events-auto",
                                        isActive 
                                          ? "border-2 border-red-500 bg-red-500/20 z-20" 
                                          : "opacity-0 z-10 pointer-events-none"
                                      )}
                                      style={{ top, left, width, height }}
                                      onMouseEnter={() => setHoveredObjectId(obj.id)}
                                      onMouseLeave={() => setHoveredObjectId(null)}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setSelectedObjectId(obj.id);
                                        const row = document.getElementById(`row-${obj.id}`);
                                        if (row) {
                                          row.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                        }
                                        transformRef.current?.zoomToElement(`bbox-${obj.id}`, 3, 400);
                                      }}
                                    >
                                    </div>
                                  );
                                })}

                                {report && report.objects.map(obj => {
                                  const isHovered = hoveredObjectId === obj.id;
                                  const isActive = isHovered || selectedObjectId === obj.id;
                                  if (!isActive) return null;

                                  let top = '0%', left = '0%';
                                  if (obj.polygon && obj.polygon.length > 0) {
                                    top = `${Math.min(...obj.polygon.map(p => p.y)) * 100}%`;
                                    left = `${Math.min(...obj.polygon.map(p => p.x)) * 100}%`;
                                  } else if (obj.boundingBox) {
                                    top = `${obj.boundingBox.ymin * 100}%`;
                                    left = `${obj.boundingBox.xmin * 100}%`;
                                  } else {
                                    return null;
                                  }

                                  return (
                                    <div 
                                      key={`label-${obj.id}`}
                                      className="absolute bg-red-500 text-white text-[10px] font-bold px-2 py-1 whitespace-nowrap rounded z-30 pointer-events-none -mt-6"
                                      style={{ top, left }}
                                    >
                                      {obj.name}
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          </TransformComponent>
                        </>
                      )}
                    </TransformWrapper>
                    {isAnalyzing && (
                      <div className="absolute inset-0 bg-black/60 flex flex-col items-center justify-center z-20 backdrop-blur-sm">
                        <Loader2 className="w-8 h-8 animate-spin text-nb-accent mb-2" />
                        <p className="text-xs text-nb-accent font-mono">Analyzing High-Res Scene...</p>
                      </div>
                    )}
                  </div>
                </div>

                {report && (
                  <div className="bg-nb-panel p-4 rounded-lg font-mono text-xs border border-nb-border">
                    <h3 className="text-nb-text-dim mb-2 uppercase tracking-wider border-b border-nb-border pb-2">Analysis Metadata</h3>
                    <div className="grid grid-cols-[80px_1fr] gap-y-2 mt-3">
                      <span className="text-nb-text-dim">Timestamp</span>
                      <span className="text-nb-text">{report.timestamp.split('T')[1].split('.')[0]}</span>
                      
                      <span className="text-nb-text-dim">Location</span>
                      <span className="text-nb-text truncate" title={report.location}>{report.location}</span>
                      
                      <span className="text-nb-text-dim">Objects</span>
                      <span className="text-nb-text">{report.objects.length} detected</span>
                    </div>
                  </div>
                )}
              </div>
            )}
            <input 
              type="file" 
              ref={fileInputRef} 
              className="hidden" 
              accept="image/*" 
              onChange={handleFileUpload}
            />
          </div>
        </Panel>

        <PanelResizeHandle className="w-1 bg-nb-border hover:bg-nb-accent/50 cursor-col-resize transition-colors" />

        {/* MIDDLE COLUMN: Data Table */}
        <Panel defaultSize={45} minSize={30} className="bg-nb-bg flex flex-col h-full overflow-hidden">
          <div className="h-12 shrink-0 flex items-center justify-between px-4 border-b border-nb-border text-xs font-semibold text-nb-text-dim uppercase tracking-wider">
            <div className="flex items-center gap-4">
              <span>JSON Object Table (Live Inference)</span>
              <button
                onClick={handleAddObject}
                className="bg-nb-accent text-black px-2 py-1 rounded font-bold hover:opacity-90 transition-colors flex items-center gap-1"
                title="Add new object manually"
              >
                + Add Object
              </button>
              
              {checkedObjectIds.size >= 2 && (
                <button
                  onClick={handleGroupSelected}
                  className="bg-nb-accent text-black px-2 py-1 rounded font-bold hover:opacity-90 transition-colors flex items-center gap-1"
                >
                  <Layers className="w-3 h-3" />
                  Group Selected ({checkedObjectIds.size})
                </button>
              )}

              <div className="flex items-center gap-1 bg-nb-bg border border-nb-border rounded h-7 px-1">
                <button 
                  onClick={handleUndo}
                  disabled={!report || reportHistory.length === 0}
                  className="p-1 text-nb-text-dim hover:text-nb-accent hover:bg-nb-hover rounded disabled:opacity-30 disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors"
                  title="Undo object modification"
                >
                  <Undo2 className="w-4 h-4" />
                </button>
                <button 
                  onClick={handleRedo}
                  disabled={!report || reportFuture.length === 0}
                  className="p-1 text-nb-text-dim hover:text-nb-accent hover:bg-nb-hover rounded disabled:opacity-30 disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors"
                  title="Redo object modification"
                >
                  <Redo2 className="w-4 h-4" />
                </button>
              </div>
            </div>
            <button 
              disabled={!report || isRevising}
              onClick={generateRevision}
              className="flex items-center gap-2 bg-nb-accent text-black hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed px-3 py-1.5 rounded-md text-xs font-bold transition-colors"
            >
              {isRevising ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
              Render Revision
            </button>
          </div>
          
          <div className="flex-1 overflow-auto custom-scrollbar bg-nb-panel">
            {!report ? (
              <div className="h-full flex items-center justify-center text-nb-text-dim text-sm italic">
                "Awaiting image upload for inference..."
              </div>
            ) : (
              <table className="w-full text-left text-xs border-collapse table-fixed min-w-max">
                <thead className="sticky top-0 bg-nb-panel drop-shadow-md z-20">
                  <tr>
                    <ResizableHeader id="select" title="" width={colWidths.select} />
                    <ResizableHeader id="id" title="ID" width={colWidths.id} />
                    <ResizableHeader id="name" title="Class / Name" width={colWidths.name} />
                    <ResizableHeader id="description" title="Description" width={colWidths.description || 200} />
                    <ResizableHeader id="color" title="Color" width={colWidths.color} />
                    <ResizableHeader id="location" title="Location" width={colWidths.location} />
                    <ResizableHeader id="orientation" title="Orientation" width={colWidths.orientation} />
                    <ResizableHeader id="material" title="Inferred Material" width={colWidths.material} />
                    <ResizableHeader id="hidden" title="Hidden Elements" width={colWidths.hidden} />
                    <ResizableHeader id="conf" title="Conf." width={colWidths.conf} />
                    <th className="p-3 text-nb-text-dim border-b border-nb-border font-medium relative select-none bg-nb-panel w-10"></th>
                  </tr>
                </thead>
                <tbody>
                  {flattenedObjects.map(({ obj, index: i, depth, hasChildren }) => (
                    <tr 
                      key={obj.id} 
                      id={`row-${obj.id}`}
                      className={cn(
                        "transition-colors select-none border-b border-nb-border cursor-pointer",
                        (hoveredObjectId === obj.id || selectedObjectId === obj.id) 
                          ? "bg-nb-accent/20" 
                          : selectedObjectId && obj.parentId === selectedObjectId 
                            ? "bg-nb-accent/10 shadow-[inset_4px_0_0_0_var(--color-nb-accent)]" 
                            : "hover:bg-nb-hover"
                      )}
                      onMouseEnter={() => setHoveredObjectId(obj.id)}
                      onMouseLeave={() => setHoveredObjectId(null)}
                      onClick={() => {
                        setSelectedObjectId(obj.id);
                        transformRef.current?.zoomToElement(`bbox-${obj.id}`, 3, 400);
                      }}
                    >
                      <td className="px-3 py-2 border-b border-nb-border align-top text-center w-8">
                        <input
                          type="checkbox"
                          checked={checkedObjectIds.has(obj.id)}
                          onChange={() => toggleObjectCheck(obj.id)}
                          onClick={(e) => e.stopPropagation()}
                          className="cursor-pointer"
                        />
                      </td>
                      <td className="px-3 py-2 border-b border-nb-border font-mono text-nb-accent font-bold align-top relative">
                        <div className="flex items-start gap-2 relative h-full min-h-[40px]" style={{ paddingLeft: `${depth * 1.5}rem` }}>
                          {depth > 0 && (
                            <div 
                              className="absolute top-0 w-3 border-l border-b border-nb-border/70 group-hover:border-nb-accent/50 transition-colors" 
                              style={{ 
                                left: `${(depth - 1) * 1.5 + 0.5}rem`, 
                                height: '18px', 
                                borderBottomLeftRadius: '4px' 
                              }} 
                            />
                          )}
                          {hasChildren ? (
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleCollapse(obj.id);
                              }}
                              className="absolute left-[-0.25rem] mt-0.5 p-1 text-nb-text-dim hover:text-nb-accent bg-nb-bg hover:bg-nb-panel border border-nb-border hover:border-nb-accent/50 rounded z-10 transition-colors flex items-center justify-center shrink-0"
                              style={{ transform: `translate(${depth * 1.5}rem, 0)` }}
                            >
                              {collapsedIds.has(obj.id) ? <ChevronRight className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                            </button>
                          ) : null}
                          <input 
                            key={`id-input-${obj.id}`}
                            className={cn(
                              "mt-0.5 w-[calc(100%-1.25rem)] bg-transparent border-b border-transparent focus:border-nb-accent outline-none transition-colors",
                              hasChildren ? "ml-6" : ""
                            )}
                            defaultValue={obj.id}
                            onBlur={(e) => {
                              const success = handleUpdateId(obj.id, e.target.value);
                              if (!success) {
                                e.target.value = obj.id;
                              }
                            }}
                          />
                        </div>
                      </td>
                      <td className="px-3 py-2 border-b border-nb-border align-top">
                        <input 
                          className="w-full bg-transparent border-b border-transparent focus:border-nb-accent text-xs outline-none transition-colors" 
                          value={obj.name}
                          onChange={(e) => handleUpdateField(i, 'name', e.target.value)}
                        />
                      </td>
                      <td className="px-3 py-2 border-b border-nb-border align-top">
                        <textarea 
                          className="w-full bg-transparent border border-transparent focus:border-nb-accent rounded p-1 text-xs outline-none transition-colors overflow-hidden resize-none min-h-[40px] m-0" 
                          value={obj.description ?? ''}
                          onChange={(e) => handleUpdateField(i, 'description', e.target.value)}
                          placeholder="Description..."
                        />
                      </td>
                      <td className="px-3 py-2 border-b border-nb-border align-top">
                        <div className="flex items-center gap-2 mb-1">
                          <div 
                            className="w-4 h-4 rounded shadow-sm border border-nb-border shrink-0" 
                            style={{ backgroundColor: getDisplayColor(obj.color) || 'transparent' }}
                            title={`Preview of ${obj.color}`}
                          />
                          <input 
                            className="w-full bg-transparent border-b border-transparent focus:border-nb-accent text-xs outline-none transition-colors" 
                            value={obj.color}
                            onChange={(e) => handleUpdateField(i, 'color', e.target.value)}
                            placeholder="r,g,b or hex"
                          />
                        </div>
                        <select 
                          className="w-full bg-nb-panel border border-nb-border rounded px-1 py-1 text-xs text-nb-text outline-none focus:border-nb-accent transition-colors"
                          value={obj.color}
                          onChange={(e) => handleUpdateField(i, 'color', e.target.value)}
                        >
                          <option value="">Select preset...</option>
                          <option value="Beige/Light brown">Beige/Light brown</option>
                          <option value="White">White</option>
                          <option value="Black">Black</option>
                          <option value="Grey">Grey</option>
                          <option value="Dark Wood">Dark Wood</option>
                          <option value="Light Wood">Light Wood</option>
                          <option value="Red">Red</option>
                          <option value="Blue">Blue</option>
                          <option value="Green">Green</option>
                          <option value="Yellow">Yellow</option>
                        </select>
                      </td>
                      <td className="px-3 py-2 border-b border-nb-border align-top text-nb-text-dim text-[11px] font-mono leading-tight">
                        <div className="flex flex-col gap-1">
                          <div className="flex items-center gap-1">
                            <span>X:</span>
                            <input 
                              type="number"
                              className="w-10 bg-transparent border-b border-transparent focus:border-nb-accent text-[11px] outline-none transition-colors"
                              value={obj.locationX ?? ''}
                              onChange={(e) => handleUpdateField(i, 'locationX', parseFloat(e.target.value))}
                            />%
                          </div>
                          <div className="flex items-center gap-1">
                            <span>Y:</span>
                            <input 
                              type="number"
                              className="w-10 bg-transparent border-b border-transparent focus:border-nb-accent text-[11px] outline-none transition-colors"
                              value={obj.locationY ?? ''}
                              onChange={(e) => handleUpdateField(i, 'locationY', parseFloat(e.target.value))}
                            />%
                          </div>
                          <input 
                            className="w-full bg-transparent border-b border-transparent focus:border-nb-accent text-[11px] outline-none transition-colors truncate" 
                            title={obj.approximateDimension}
                            value={obj.approximateDimension ?? ''}
                            onChange={(e) => handleUpdateField(i, 'approximateDimension', e.target.value)}
                            placeholder="Dimension..."
                          />
                        </div>
                      </td>
                      <td className="px-3 py-2 border-b border-nb-border align-top text-nb-text-dim text-[11px] leading-tight">
                        <div className="flex flex-col gap-1">
                          <span className="truncate title-full" title={obj.objectOrientation}>Rot: {obj.objectOrientation ?? 'N/A'}</span>
                          <span className="truncate title-full" title={obj.orientationToVanishingPoint}>VP: {obj.orientationToVanishingPoint ?? 'N/A'}</span>
                        </div>
                      </td>
                      <td className="px-3 py-2 border-b border-nb-border align-top">
                        <div className="flex gap-2 items-start">
                          <input 
                            className="w-full bg-transparent border-b border-transparent focus:border-nb-accent text-xs outline-none transition-colors" 
                            title={obj.inferredMaterial}
                            value={obj.inferredMaterial}
                            onChange={(e) => handleUpdateField(i, 'inferredMaterial', e.target.value)}
                          />
                          <button 
                            className="w-6 h-6 rounded flex items-center justify-center border bg-nb-panel border-nb-border text-nb-text-dim hover:text-nb-accent hover:border-nb-accent transition-colors shrink-0" 
                            onClick={(e) => { e.stopPropagation(); handleSearchAlternativesClick(obj.id, obj.name, obj.inferredMaterial); }}
                            title="Search internet for material/product alternatives"
                          >
                            <Globe className="w-3 h-3" />
                          </button>
                          <div className="relative shrink-0" title="Upload texture/image for this object">
                            <input 
                              type="file" 
                              className="absolute inset-0 opacity-0 cursor-pointer w-full h-full z-10"
                              accept="image/*"
                              onChange={(e) => handleObjectImageUpload(i, e)}
                            />
                            <div className={cn("w-6 h-6 rounded flex items-center justify-center border transition-colors", obj.replacementImageBase64 ? "bg-nb-accent/20 border-nb-accent text-nb-accent" : "bg-nb-panel border-nb-border text-nb-text-dim hover:text-nb-text hover:border-nb-text-dim")}>
                              {obj.replacementImageBase64 ? <ImageIcon className="w-3 h-3" /> : <UploadCloud className="w-3 h-3" />}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-2 border-b border-nb-border align-top">
                        <textarea 
                          className="w-full bg-transparent border border-transparent focus:border-nb-accent rounded p-1 text-xs outline-none transition-colors overflow-hidden resize-none min-h-[40px] m-0" 
                          value={obj.hiddenElements}
                          onChange={(e) => handleUpdateField(i, 'hiddenElements', e.target.value)}
                        />
                      </td>
                      <td className="px-3 py-2 border-b border-nb-border font-mono text-[#10b981] font-bold align-top">
                        {(obj.confidenceScore * 100).toFixed(0)}%
                      </td>
                      <td className="px-3 py-2 border-b border-nb-border align-top text-center">
                        <button
                          onClick={(e) => { e.stopPropagation(); handleDeleteObject(obj.id, obj.name); }}
                          className="p-1 text-nb-text-dim hover:text-red-500 hover:bg-nb-hover rounded transition-colors"
                          title="Delete Object"
                        >
                          <Trash className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </Panel>

        <PanelResizeHandle className="w-1 bg-nb-border hover:bg-nb-accent/50 cursor-col-resize transition-colors" />

        {/* RIGHT COLUMN: Output & Visualization */}
        <Panel defaultSize={30} minSize={20} className="bg-nb-bg flex flex-col h-full overflow-hidden">
          <div className="flex border-b border-nb-border">
            <button 
              className={cn("flex-1 py-3 text-xs font-semibold uppercase tracking-widest transition-colors", activeTab === 'phase1' ? 'bg-nb-panel text-nb-text border-t-2 border-nb-accent' : 'text-nb-text-dim hover:text-nb-text')}
              onClick={() => setActiveTab('phase1')}
            >
              Phase 1: Revision
            </button>
            <button 
              className={cn("flex-1 py-3 text-xs font-semibold uppercase tracking-widest transition-colors", activeTab === 'phase2' ? 'bg-nb-panel text-nb-text border-t-2 border-nb-accent' : 'text-nb-text-dim hover:text-nb-text')}
              onClick={() => setActiveTab('phase2')}
            >
              Phase 2: Timeline
            </button>
          </div>

          <div className="flex-1 overflow-auto p-4 flex flex-col bg-[#050505] relative">
            {activeTab === 'phase1' && (
              <div className="flex-1 flex flex-col items-center justify-center">
                <div className="w-[90%] aspect-[4/3] border border-dashed border-nb-border relative flex items-center justify-center overflow-hidden">
                  {revisedImage ? (
                    <TransformWrapper>
                      {({ zoomIn, zoomOut, resetTransform }) => (
                        <>
                          <div className="absolute right-2 bottom-2 flex flex-col gap-1 z-30 bg-black/60 p-1 rounded backdrop-blur-md border border-nb-border">
                            <button onClick={() => zoomIn()} className="w-8 h-8 flex items-center justify-center text-nb-text hover:text-nb-accent bg-nb-panel rounded transition-colors"><ZoomIn className="w-4 h-4" /></button>
                            <button onClick={() => zoomOut()} className="w-8 h-8 flex items-center justify-center text-nb-text hover:text-nb-accent bg-nb-panel rounded transition-colors"><ZoomOut className="w-4 h-4" /></button>
                            <button onClick={() => resetTransform()} className="w-8 h-8 flex items-center justify-center text-nb-text hover:text-nb-accent bg-nb-panel rounded transition-colors"><Maximize className="w-4 h-4" /></button>
                          </div>
                          <TransformComponent wrapperStyle={{ width: "100%", height: "100%" }}>
                            <div className="w-full h-full flex items-center justify-center relative">
                              <img src={revisedImage} alt="Revised" className="max-w-full max-h-full object-contain" />
                            </div>
                          </TransformComponent>
                        </>
                      )}
                    </TransformWrapper>
                  ) : isRevising ? (
                    <div className="flex flex-col items-center">
                      <Loader2 className="w-8 h-8 animate-spin text-nb-accent mb-4" />
                      <span className="text-xs text-nb-text-dim">Generating phase 1 revision...</span>
                    </div>
                  ) : (
                    <>
                      <div className="absolute top-[10%] left-[10%] w-[80%] h-[30%] border-b-2 border-[#555]">
                        <div className="w-full h-full bg-[linear-gradient(45deg,transparent_45%,#444_45%,#444_55%,transparent_55%)] bg-[length:20px_20px] opacity-30"></div>
                      </div>
                      <span className="text-nb-text-dim text-xs z-10 bg-black/50 px-2 py-1 absolute">Awaiting Render Revision</span>
                    </>
                  )}
                  <div className="absolute top-2 right-2 font-mono text-[9px] text-nb-accent tracking-widest bg-black/50 px-2 py-1 rounded">X-RAY WIREFRAME MODE</div>
                </div>
              </div>
            )}

            {activeTab === 'phase2' && (
              <div className="flex-1 flex flex-col">
                <div className="flex justify-between items-center mb-4 shrink-0">
                  <h3 className="text-xs font-semibold text-nb-text flex items-center gap-2 uppercase tracking-widest">
                    Construction Timeline
                  </h3>
                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-1 bg-nb-bg border border-nb-border rounded h-7 px-1 mr-1">
                      <button 
                        onClick={handleStageUndo}
                        disabled={stageHistory.length === 0}
                        className="p-1 text-nb-text-dim hover:text-nb-accent hover:bg-nb-hover rounded disabled:opacity-30 disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors"
                        title="Undo timeline modifications"
                      >
                        <Undo2 className="w-4 h-4" />
                      </button>
                      <button 
                        onClick={handleStageRedo}
                        disabled={stageFuture.length === 0}
                        className="p-1 text-nb-text-dim hover:text-nb-accent hover:bg-nb-hover rounded disabled:opacity-30 disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors"
                        title="Redo timeline modifications"
                      >
                        <Redo2 className="w-4 h-4" />
                      </button>
                    </div>
                    <button 
                      onClick={() => {
                        setVideoFrameIndex(0);
                        setIsVideoPaused(false);
                        setIsPlayingVideo(true);
                        setVeoVideoUrl(null); // Clear Veo video if playing normal sequence
                      }}
                      disabled={!stages.some(s => s !== null)}
                      className="flex items-center gap-2 bg-nb-panel border border-nb-border text-nb-text hover:text-nb-accent disabled:opacity-50 disabled:cursor-not-allowed px-3 py-1.5 rounded text-xs font-bold transition-colors"
                      title="Play Simulation Sequence"
                    >
                      <Play className="w-3 h-3" /> Sequence
                    </button>
                    <button 
                      onClick={handleGenerateVeo}
                      disabled={!stages.some(s => s !== null) || isGeneratingVeo}
                      className="flex items-center gap-2 bg-nb-panel border border-nb-border text-nb-text hover:text-nb-accent disabled:opacity-50 disabled:cursor-not-allowed px-3 py-1.5 rounded text-xs font-bold transition-colors"
                      title="Generate Realistic Flow Video with Veo AI"
                    >
                      {isGeneratingVeo ? <Loader2 className="w-3 h-3 animate-spin" /> : <Film className="w-3 h-3" />} 
                      {isGeneratingVeo ? "Generating..." : "Veo Reality"}
                    </button>
                    <button 
                      onClick={startSimulation}
                      disabled={!report || isSimulating}
                      className="flex items-center gap-2 bg-nb-accent text-black hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed px-3 py-1.5 rounded text-xs font-bold transition-colors"
                    >
                      {isSimulating ? <Loader2 className="w-3 h-3 animate-spin"/> : <Play className="w-3 h-3"/>}
                      Start Build
                    </button>
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto custom-scrollbar space-y-3">
                  {stagePrompts.map((desc, i) => (
                    <div key={i} className="bg-nb-panel border border-nb-border rounded-lg overflow-hidden flex shadow-sm relative group">
                      <div 
                        className="w-24 h-24 bg-black border-r border-nb-border shrink-0 flex items-center justify-center relative cursor-pointer"
                        onClick={() => setSelectedStageIndex(i)}
                      >
                        {stages[i] ? (
                          <>
                            <img src={stages[i]!} alt={`Stage ${i+1}`} className="w-full h-full object-cover transition-opacity group-hover:opacity-60" />
                            <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                              <ZoomIn className="w-6 h-6 text-white" />
                            </div>
                          </>
                        ) : (
                          isSimulating && activeStageIndex === i ? (
                            <Loader2 className="w-5 h-5 animate-spin text-nb-accent" />
                          ) : (
                            <>
                              <span className="font-mono text-xl font-bold text-[#333] transition-opacity group-hover:opacity-0">{i+1}</span>
                              <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                                <ZoomIn className="w-6 h-6 text-nb-text-dim" />
                              </div>
                            </>
                          )
                        )}
                      </div>
                      <div className="p-3 flex flex-col justify-center flex-1 relative pr-12">
                        <div className="flex items-center justify-between mb-1">
                          <div className="text-[10px] uppercase tracking-wider text-nb-accent font-bold">Stage {i+1}</div>
                          <div className="relative shrink-0 flex items-center group/tooltip cursor-pointer" title="Upload a visual style reference image to guide this stage (optional)">
                            <input 
                              type="file" 
                              className="absolute inset-0 opacity-0 cursor-pointer w-full h-full z-10"
                              accept="image/*"
                              onChange={(e) => handleStageReferenceUpload(i, e)}
                            />
                            <div className={cn("w-5 h-5 rounded flex items-center justify-center border transition-colors", stageReferences[i] ? "bg-nb-accent/20 border-nb-accent text-nb-accent" : "bg-transparent border-nb-border text-nb-text-dim hover:text-nb-text hover:border-nb-text-dim")}>
                              {stageReferences[i] ? <ImageIcon className="w-3 h-3" /> : <UploadCloud className="w-3 h-3" />}
                            </div>
                          </div>
                        </div>
                        <PromptEditor
                          value={desc}
                          onChange={(val) => {
                            const newPrompts = [...stagePrompts];
                            newPrompts[i] = val;
                            saveStageHistory();
                            setStagePrompts(newPrompts);
                          }}
                          onReset={() => {
                            const newPrompts = [...stagePrompts];
                            newPrompts[i] = STAGES[i];
                            saveStageHistory();
                            setStagePrompts(newPrompts);
                          }}
                          defaultPrompt={STAGES[i]}
                          rows={3}
                        />
                        
                        <div className="absolute right-3 top-1/2 -translate-y-1/2 flex flex-col gap-2">
                          {stages[i] && (
                            <button 
                              className="p-2 text-nb-text-dim hover:text-nb-accent bg-black/20 hover:bg-black/40 rounded transition-colors"
                              onClick={(e) => handleDownloadImage(stages[i]!, `stage-${i+1}.jpg`, e)}
                              title="Download Stage Image"
                            >
                              <Download className="w-4 h-4" />
                            </button>
                          )}
                          <button 
                            className="p-2 text-nb-text-dim hover:text-nb-accent bg-black/20 hover:bg-black/40 rounded transition-colors disabled:opacity-50"
                            onClick={() => generateSingleStage(i)}
                            disabled={isSimulating}
                            title="Generate this stage"
                          >
                            {isSimulating && activeStageIndex === i ? <Loader2 className="w-4 h-4 animate-spin"/> : <Wand2 className="w-4 h-4" />}
                          </button>
                          {(stages[i] && (i < stages.length - 1 ? stages[i+1] : originalImage)) && (
                            <button
                              className="p-2 text-nb-text-dim hover:text-nb-accent bg-black/20 hover:bg-black/40 rounded transition-colors disabled:opacity-50"
                              onClick={() => handleGenerateStageVideo(i)}
                              disabled={generatingVideoIndex !== null}
                              title={`Generate Veo Transition Video to ${i < stages.length - 1 ? 'Stage ' + (i+2) : 'Final Image'}`}
                            >
                              {generatingVideoIndex === i ? <Loader2 className="w-4 h-4 animate-spin text-nb-accent"/> : <Video className="w-4 h-4" />}
                            </button>
                          )}
                          {stageVideos[i] && (
                            <button
                               className="p-2 text-nb-accent hover:text-white bg-black/20 hover:bg-black/40 rounded transition-colors"
                               onClick={() => {
                                  setVeoVideoUrl(stageVideos[i]);
                                  setIsPlayingVideo(true);
                               }}
                               title="Play Veo Stage Video"
                            >
                               <Play className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Panel>
        </PanelGroup>
          </main>
        </Panel>

        <PanelResizeHandle className="h-1 bg-nb-border hover:bg-nb-accent/50 cursor-row-resize transition-colors w-full shrink-0 z-50 relative" />

        {/* FOOTER TIMELINE */}
        <Panel defaultSize={15} minSize={5} className="flex flex-col">
          <footer className="flex-1 border-t border-nb-border flex px-6 items-center gap-6 bg-nb-panel">
            <div className="w-32 text-[11px] font-bold text-nb-text-dim leading-snug">
              PHASE 2:<br/>CONSTRUCTION TIMELINE
            </div>
            <div className="flex-1 flex justify-between items-center relative px-4">
              <div className="absolute top-1/2 left-0 right-0 h-px bg-nb-border -translate-y-1/2 z-0"></div>
              {stagePrompts.map((_, i) => {
                const isActive = stages[i] !== null || activeStageIndex === i;
                return (
                  <div key={i} className="relative z-10 flex flex-col items-center group">
                    <div className={cn(
                      "w-3 h-3 rounded-full border-[3px] border-nb-panel transition-all duration-300",
                      isActive ? "bg-nb-accent shadow-[0_0_10px_var(--color-nb-accent)]" : "bg-nb-border"
                    )}></div>
                    <div className={cn(
                      "absolute top-5 text-[9px] whitespace-nowrap transition-colors whitespace-nowrap font-medium",
                      isActive ? "text-nb-accent font-bold" : "text-nb-text-dim group-hover:text-nb-text"
                    )}>
                      0{i+1}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="w-32 flex justify-end">
              <button 
                onClick={handleExportNB2}
                disabled={isExporting}
                className="bg-transparent border border-nb-border text-nb-text hover:bg-nb-hover hover:border-nb-text-dim px-4 py-2 rounded font-semibold text-[11px] transition-colors whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
              >
                {isExporting ? <Loader2 className="w-3 h-3 animate-spin"/> : <Download className="w-3 h-3"/>}
                {isExporting ? 'Exporting...' : 'Export to NB2'}
              </button>
            </div>
          </footer>
        </Panel>
      </PanelGroup>

      {/* STAGE IMAGE MODAL */}
      {selectedStageIndex !== null && !isPlayingVideo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 backdrop-blur-sm p-4 md:p-10">
          <div className="relative w-full h-full max-w-6xl max-h-[90vh] bg-nb-bg border border-nb-border flex flex-col shadow-2xl rounded-lg overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-nb-border shrink-0 bg-nb-panel">
              <div className="flex flex-col flex-1 mr-4">
                <span className="text-nb-accent font-bold text-lg uppercase tracking-widest leading-none mb-1">Stage {selectedStageIndex + 1}</span>
                <PromptEditor
                  value={stagePrompts[selectedStageIndex]}
                  onChange={(val) => {
                    const newPrompts = [...stagePrompts];
                    newPrompts[selectedStageIndex] = val;
                    saveStageHistory();
                    setStagePrompts(newPrompts);
                  }}
                  onReset={() => {
                    const newPrompts = [...stagePrompts];
                    newPrompts[selectedStageIndex] = STAGES[selectedStageIndex];
                    saveStageHistory();
                    setStagePrompts(newPrompts);
                  }}
                  defaultPrompt={STAGES[selectedStageIndex]}
                  rows={2}
                />
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button 
                  onClick={() => generateSingleStage(selectedStageIndex)}
                  disabled={isSimulating}
                  className="p-2 text-nb-text hover:text-nb-accent bg-nb-panel border border-nb-border rounded hover:bg-nb-hover transition-colors flex items-center gap-2 text-sm disabled:opacity-50"
                  title="Regenerate this stage image using the current prompt"
                >
                  {isSimulating && activeStageIndex === selectedStageIndex ? <Loader2 className="w-4 h-4 animate-spin"/> : <Wand2 className="w-4 h-4"/>} 
                  {isSimulating && activeStageIndex === selectedStageIndex ? 'Generating...' : 'Regenerate'}
                </button>
                <button 
                  onClick={(e) => stages[selectedStageIndex] && handleDownloadImage(stages[selectedStageIndex]!, `stage-${selectedStageIndex + 1}.jpg`, e)}
                  disabled={!stages[selectedStageIndex]}
                  className="p-2 text-nb-text hover:text-nb-accent bg-nb-panel border border-nb-border rounded hover:bg-nb-hover transition-colors flex items-center gap-2 text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Download className="w-4 h-4" /> Download
                </button>
                <button 
                  onClick={() => setSelectedStageIndex(null)}
                  className="p-2 text-nb-text hover:text-white bg-nb-panel border border-nb-border rounded hover:bg-red-500/20 hover:border-red-500/50 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            
            <div className="flex-1 overflow-hidden relative flex items-center justify-center bg-[#050505]">
              <TransformWrapper>
                {({ zoomIn, zoomOut, resetTransform }) => (
                  <>
                    <div className="absolute right-4 bottom-4 flex flex-col gap-2 z-30 bg-black/60 p-2 rounded-lg backdrop-blur-md border border-nb-border">
                      <button onClick={() => zoomIn()} className="w-10 h-10 flex items-center justify-center text-nb-text hover:text-nb-accent bg-nb-panel border border-nb-border rounded transition-colors"><ZoomIn className="w-5 h-5" /></button>
                      <button onClick={() => zoomOut()} className="w-10 h-10 flex items-center justify-center text-nb-text hover:text-nb-accent bg-nb-panel border border-nb-border rounded transition-colors"><ZoomOut className="w-5 h-5" /></button>
                      <button onClick={() => resetTransform()} className="w-10 h-10 flex items-center justify-center text-nb-text hover:text-nb-accent bg-nb-panel border border-nb-border rounded transition-colors"><Maximize className="w-5 h-5" /></button>
                    </div>
                    <TransformComponent wrapperStyle={{ width: "100%", height: "100%" }}>
                      <div className="w-[100vw] h-[100vh] flex items-center justify-center">
                        {stages[selectedStageIndex] ? (
                          <img 
                            src={stages[selectedStageIndex]!} 
                            alt={`Stage ${selectedStageIndex + 1} Fullscreen`} 
                            className="max-w-full max-h-full object-contain pointer-events-none" 
                          />
                        ) : (
                          <div className="flex flex-col items-center justify-center text-nb-text-dim">
                            {isSimulating && activeStageIndex === selectedStageIndex ? (
                              <Loader2 className="w-16 h-16 animate-spin text-nb-accent mb-6" />
                            ) : (
                              <ImageIcon className="w-24 h-24 opacity-20 mb-6" />
                            )}
                            <span className="text-2xl font-bold tracking-widest">{isSimulating && activeStageIndex === selectedStageIndex ? 'GENERATING...' : 'NO IMAGE GENERATED YET'}</span>
                          </div>
                        )}
                      </div>
                    </TransformComponent>
                  </>
                )}
              </TransformWrapper>
            </div>
          </div>
        </div>
      )}

      {/* ALTERNATIVES MODAL */}
      {activeAlternativeSearch && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4" onClick={() => setActiveAlternativeSearch(null)}>
          <div 
            className="w-full max-w-2xl bg-nb-bg border border-nb-border rounded-lg shadow-2xl flex flex-col overflow-hidden max-h-[85vh]"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-nb-border bg-nb-panel shrink-0">
              <div>
                <h3 className="text-sm font-bold text-nb-text uppercase tracking-widest flex items-center gap-2">
                  <Globe className="w-4 h-4 text-nb-accent" />
                  Internet Alternatives
                </h3>
                <p className="text-xs text-nb-text-dim mt-1">Searching products for: <span className="text-nb-accent font-semibold">{activeAlternativeSearch.objName}</span> ({activeAlternativeSearch.material})</p>
              </div>
              <button 
                onClick={() => setActiveAlternativeSearch(null)}
                className="text-nb-text-dim hover:text-nb-accent transition-colors p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <div className="flex-1 overflow-y-auto p-5 custom-scrollbar bg-[#0a0a0a]">
              {activeAlternativeSearch.loading ? (
                <div className="flex flex-col items-center justify-center py-16 text-nb-text-dim">
                  <Loader2 className="w-8 h-8 animate-spin text-nb-accent mb-4" />
                  <p className="text-sm font-mono tracking-widest uppercase">Consulting Search...</p>
                </div>
              ) : activeAlternativeSearch.results.length === 0 ? (
                <div className="text-center py-10 text-nb-text-dim text-sm">
                  No alternatives found.
                </div>
              ) : (
                <div className="flex flex-col gap-4">
                  {activeAlternativeSearch.results.map((alt, i) => (
                    <a key={i} href={alt.link} target="_blank" rel="noopener noreferrer" className="group flex flex-col md:flex-row gap-4 p-4 rounded-lg border border-nb-border bg-nb-panel hover:bg-nb-hover hover:border-nb-text-dim transition-all">
                      {alt.imageUrl && (
                        <div className="w-24 h-24 shrink-0 rounded bg-black flex items-center justify-center overflow-hidden border border-nb-border group-hover:border-nb-accent/50 transition-colors">
                          <img src={alt.imageUrl} alt={alt.title} className="w-full h-full object-cover" />
                        </div>
                      )}
                      <div className="flex-1 flex flex-col justify-center">
                        <div className="flex justify-between items-start gap-4 mb-1">
                          <h4 className="text-sm font-bold text-nb-text group-hover:text-nb-accent transition-colors line-clamp-2">{alt.title}</h4>
                          <ExternalLink className="w-4 h-4 text-nb-text-dim group-hover:text-nb-accent shrink-0" />
                        </div>
                        {alt.price && <div className="text-xs font-mono font-bold text-green-400 mb-2">{alt.price}</div>}
                        <p className="text-xs text-nb-text-dim leading-relaxed line-clamp-3">{alt.snippet}</p>
                      </div>
                    </a>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* VIDEO PLAYER MODAL */}
      {isPlayingVideo && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/95 backdrop-blur-sm p-4 md:p-10">
          <div className="relative w-full h-full max-w-6xl max-h-[90vh] bg-black border border-nb-border flex flex-col shadow-2xl rounded-lg overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-nb-border shrink-0 bg-nb-panel">
              <div className="flex flex-col">
                <span className="text-nb-accent font-bold text-lg uppercase tracking-widest leading-none">Simulation Video</span>
                <span className="text-nb-text-dim text-xs mt-1">Playing generated sequence</span>
              </div>
              <div className="flex items-center gap-3">
                {veoVideoUrl ? (
                  <a
                    href={veoVideoUrl}
                    download="veo_simulation.mp4"
                    className="flex items-center gap-2 bg-nb-accent text-black px-3 py-1.5 rounded hover:opacity-90 transition-colors text-xs font-bold"
                    title="Download Veo Video"
                  >
                    <Download className="w-4 h-4" />
                    Download Video
                  </a>
                ) : (
                  <button
                    onClick={handleDownloadVideo}
                    disabled={isExporting}
                    className="flex items-center gap-2 bg-nb-accent text-black px-3 py-1.5 rounded hover:opacity-90 transition-colors text-xs font-bold disabled:opacity-50"
                    title={`Download as WebM (${videoFps} FPS)`}
                  >
                    {isExporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                    Download WebM
                  </button>
                )}
                <button 
                  onClick={() => setIsPlayingVideo(false)}
                  className="p-2 text-nb-text hover:text-white bg-nb-panel border border-nb-border rounded hover:bg-red-500/20 hover:border-red-500/50 transition-colors"
                  title="Close Video Player"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            
            <div className="flex-1 overflow-hidden relative flex items-center justify-center bg-[#000]">
              {veoVideoUrl ? (
                <div className="w-full h-full flex items-center justify-center relative">
                  <video 
                    src={veoVideoUrl}
                    controls
                    autoPlay
                    loop
                    className="max-w-full max-h-full object-contain"
                  />
                </div>
              ) : (
                <>
                  <div className="w-full h-full flex items-center justify-center relative">
                    {(() => {
                      const validFrames = [originalImage, ...stages.filter(s => s !== null)] as string[];
                      return validFrames.map((frameSrc, index) => (
                        <img 
                          key={index}
                          src={frameSrc} 
                          alt={`Frame ${index}`} 
                          className={cn(
                            "absolute max-w-full max-h-full object-contain pointer-events-none transition-opacity duration-500", 
                            videoFrameIndex === index ? "opacity-100" : "opacity-0"
                          )} 
                        />
                      ));
                    })()}
                  </div>
                  <div className="absolute bottom-20 left-1/2 -translate-x-1/2 w-full max-w-lg flex items-center gap-3 bg-nb-panel/80 backdrop-blur rounded-full px-4 py-2 border border-nb-border shadow-xl">
                    <span className="text-[10px] font-mono text-nb-text-dim w-4 text-center">0</span>
                    {(() => {
                      const maxFrames = [originalImage, ...stages.filter(s => s !== null)].length - 1;
                      return (
                        <input
                          type="range"
                          min={0}
                          max={maxFrames > 0 ? maxFrames : 1}
                          value={videoFrameIndex}
                          onChange={(e) => {
                            setVideoFrameIndex(Number(e.target.value));
                            setIsVideoPaused(true);
                          }}
                          className="w-full flex-1 h-1 bg-nb-bg rounded-lg appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:bg-nb-accent [&::-webkit-slider-thumb]:rounded-full hover:[&::-webkit-slider-thumb]:scale-110 [&::-webkit-slider-thumb]:transition-transform [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:bg-nb-accent [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-none hover:[&::-moz-range-thumb]:scale-110 [&::-moz-range-thumb]:transition-transform"
                        />
                      );
                    })()}
                    <span className="text-[10px] font-mono text-nb-text-dim w-4 text-center">{[originalImage, ...stages.filter(s => s !== null)].length - 1}</span>
                  </div>
                  <div className="absolute bottom-4 left-1/2 -translate-x-1/2 bg-nb-panel/80 backdrop-blur border border-nb-border px-4 py-2 rounded-full flex items-center gap-4 shadow-xl">
                    <button
                      onClick={() => {
                        setVideoFrameIndex((prev) => Math.max(0, prev - 1));
                        setIsVideoPaused(true);
                      }}
                      className="p-1 text-nb-text hover:text-white transition-colors"
                      title="Previous Frame"
                    >
                      <ChevronLeft className="w-5 h-5" />
                    </button>
                    <button
                      onClick={() => setIsVideoPaused(!isVideoPaused)}
                      className="p-1 text-nb-text hover:text-white transition-colors"
                      title={isVideoPaused ? "Play" : "Pause"}
                    >
                      {isVideoPaused ? <Play className="w-5 h-5" /> : <Pause className="w-5 h-5" />}
                    </button>
                    <button
                      onClick={() => {
                        const validFrames = [originalImage, ...stages.filter(s => s !== null)];
                        setVideoFrameIndex((prev) => Math.min(validFrames.length - 1, prev + 1));
                        setIsVideoPaused(true);
                      }}
                      className="p-1 text-nb-text hover:text-white transition-colors"
                      title="Next Frame"
                    >
                      <ChevronRight className="w-5 h-5" />
                    </button>
                    <div className="w-px h-4 bg-nb-border mx-2" />
                    <button
                      onClick={() => setIsVideoLooping(!isVideoLooping)}
                      className={cn(
                        "p-1 transition-colors",
                        isVideoLooping ? "text-nb-accent" : "text-nb-text hover:text-white"
                      )}
                      title={isVideoLooping ? "Loop On" : "Loop Off"}
                    >
                      <Repeat className="w-5 h-5" />
                    </button>
                    <div className="w-px h-4 bg-nb-border mx-2" />
                    <span className="text-xs font-mono font-bold text-nb-accent tracking-widest whitespace-nowrap">
                      FRAME {videoFrameIndex} / {[originalImage, ...stages.filter(s => s !== null)].length - 1}
                    </span>
                    <div className="w-px h-4 bg-nb-border mx-2" />
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] text-nb-text-dim uppercase tracking-wider font-bold">Speed:</span>
                      <select
                        value={videoFps}
                        onChange={(e) => setVideoFps(Number(e.target.value))}
                        className="bg-transparent text-xs font-mono font-bold text-nb-accent outline-none cursor-pointer"
                      >
                        <option value={0.5}>0.5 FPS</option>
                        <option value={1}>1 FPS</option>
                        <option value={2}>2 FPS</option>
                        <option value={4}>4 FPS</option>
                        <option value={10}>10 FPS</option>
                      </select>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
