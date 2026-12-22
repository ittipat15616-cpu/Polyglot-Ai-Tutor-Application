import { useState, useEffect, useRef, useCallback } from 'react';
import { Book, BookOpen, BookMarked, Video, Pencil, Layers, FileSignature, UserCircle, Sparkles, Clock, Phone, Library, MessageSquare, Download, Gamepad2, Bot, LogOut, ZoomIn, ZoomOut, Timer, Shield, Calendar, Captions, Smartphone, Music, Film, Newspaper, ChevronLeft, ChevronRight, Languages, Users, ClipboardCheck, Crop } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import LoginArea, { UserProfile } from './components/LoginArea';
import LessonsArea from './components/LessonsArea';
import VideoCallArea from './components/VideoCallArea';
import ExercisesArea from './components/ExercisesArea';
import FlashcardsArea from './components/FlashcardsArea';
import ExamsArea from './components/ExamsArea';
import MockTestsTabArea from './components/MockTestsTabArea';
import CinemaArea from './components/cinema/CinemaArea';
import KaraokeArea from './components/karaoke/KaraokeArea';
import ReadingArea from './components/reading/ReadingArea';
import StudyHubArea from './components/wordbook/StudyHubArea';
import ContactArea from './components/ContactArea';
import AdminDashboardArea from './components/AdminDashboardArea';
import VocabArea from './components/VocabArea';
import VocabExamArea from './components/VocabExamArea';
import LearningPlanModal from './components/LearningPlanModal';
import VocabGamesArea from './components/VocabGamesArea';
import TranslatorArea from './components/translator/TranslatorArea';
import TutorialOverlay from './components/tutorial/TutorialOverlay';
import { TUTORIAL_SCRIPTS, resolveTutorialTopics, TutorialTopicOption } from './data/tutorialData';
import {
  TUTORIAL_CONTEXT_EVENT,
  OPEN_TUTORIAL_EVENT,
  TutorialContextChangeDetail,
  OpenTutorialGuideDetail,
  hasVisitedTutorialTab,
  markTutorialTabVisited,
} from './utils/tutorialContext';
import { auth, initAuth, logout, listenToUserSession } from './firebase';
import { CommunityHubArea } from './components/community/CommunityHubArea';
import { PlacementTestArea } from './components/placement/PlacementTestArea';
import { PlacementWelcomeModal } from './components/placement/PlacementWelcomeModal';
import {
  dismissPlacementWelcome,
  hasAnyLocalPlacementAttempt,
  isPlacementWelcomeDismissed,
} from './services/placementService';
import SubscriptionModal from './components/SubscriptionModal';
import ByokModal from './components/ByokModal';
import { loadUserSubscription, getTotalCredits, clearSubscriptionCache } from './services/subscriptionService';
import {
  clearLocalByokSession,
  hasActiveByokKey,
  getByokCallRates,
  formatByokCallRateShort,
  syncByokDailyUsageWithFirestore,
  syncByokKeyWithFirestore,
} from './services/byokService';
import { UserSubscriptionState, TIER_CONFIGS, isAdminEmail, isSuperAdminEmail } from './types/subscription';
import { Crown, Zap, Lock, Key } from 'lucide-react';
import { playThaiTTS } from './utils/audio';
import CountdownTimer from './components/CountdownTimer';
import AIAssistantContext from './components/AIAssistantContext';
import { InAppBrowserOverlay } from './components/InAppBrowserOverlay';
import { InstallPromptModal } from './components/InstallPromptModal';
import { UpdatePrompt } from './components/UpdatePrompt';
import { showAlert } from './components/AppDialogProvider';
import PromoStudioRecorder from './components/recorder/PromoStudioRecorder';
import MobileCameraOverlay from './components/recorder/MobileCameraOverlay';
import StandaloneSubtitleModal from './components/recorder/StandaloneSubtitleModal';
import {
  getDueWordCount,
  normalizeWordbookLang,
  resetWordbookMemoryCache,
  syncWordbookWithFirestore,
} from './services/wordbookService';
import {
  resetReadingMemoryCache,
  syncCustomArticlesWithFirestore,
  syncReadingProgressWithFirestore,
} from './services/readingService';
import LegalCenterModal from './components/LegalCenterModal';
import ScreenSnipTranslator from './components/snip/ScreenSnipTranslator';
import NotificationCenterModal from './components/NotificationCenterModal';
import GeminiAiGuideWidget from './components/guide/GeminiAiGuideWidget';
import {
  AnalyticsFeatureKey,
  installGlobalErrorListeners,
  trackFunnelEvent,
} from './services/telemetryService';

const NAV_ITEMS = [
  { id: 'call',       icon: Video,          label: 'วิดีโอคอล'    },
  { id: 'placement',  icon: ClipboardCheck, label: 'วัดระดับภาษา' },
  { id: 'lessons',    icon: Library,        label: 'คลังคำศัพท์' },
  { id: 'flashcards', icon: BookOpen,       label: 'แฟลชการ์ด'    },
  { id: 'vocab',      icon: Pencil,         label: 'คัดศัพท์'     },
  { id: 'vocab_exam', icon: FileSignature,  label: 'สอบศัพท์'     },
  { id: 'vocab_games',icon: Gamepad2,      label: 'เกมคำศัพท์'   },
  { id: 'translate',  icon: Languages,     label: 'แปลภาษา'     },
  { id: 'exercises',  icon: Book,           label: 'บทเรียน'      },
  { id: 'exams',      icon: Layers,         label: 'ข้อสอบ'       },
  { id: 'mocktests',  icon: Clock,          label: 'จำลองสอบ'     },
  { id: 'cinema',     icon: Film,           label: 'โรงหนังภาษา'  },
  { id: 'karaoke',    icon: Music,          label: 'คาราโอเกะ'    },
  { id: 'reading',    icon: Newspaper,      label: 'อ่านเรื่องสั้น' },
  { id: 'study_hub',  icon: BookMarked,     label: 'สมุดเรียน'    },
  { id: 'community',  icon: Users,          label: 'ชุมชน'       },
  { id: 'contact',    icon: Phone,          label: 'ติดต่อ'     },
];

function RealtimeClock() {
  const [time, setTime] = useState(new Date());

  useEffect(() => {
    const timer = setInterval(() => setTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const thDate = time.toLocaleDateString('th-TH', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
  const thTime = time.toLocaleTimeString('th-TH');

  return (
    <div className="hidden lg:flex items-center gap-1.5 ml-3 px-3 py-1 bg-indigo-50/80 border border-indigo-100 rounded-lg shadow-sm text-xs text-indigo-700 font-medium whitespace-nowrap">
      <Clock size={12} className="text-indigo-500" />
      <span>{thDate} เวลา {thTime}</span>
    </div>
  );
}

export default function App() {
  const [activeTab, setActiveTab] = useState(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.get('tab') === 'placement') return 'placement';
      if (params.get('tab') === 'vocab_games' || params.get('gameRoom')) return 'vocab_games';
      if (params.get('tab') === 'cinema') return 'cinema';
      if (params.get('tab') === 'karaoke' || params.get('karaokeRoom')) return 'karaoke';
      if (params.get('tab') === 'community' || params.get('room')) return 'community';
    }
    return 'call';
  });
  const [showPlacementWelcome, setShowPlacementWelcome] = useState(false);
  const [initialCommunityRoomCode, setInitialCommunityRoomCode] = useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      const code = new URLSearchParams(window.location.search).get('room');
      return code ? code.trim().toUpperCase().slice(0, 12) : null;
    }
    return null;
  });
  const [initialGameRoomCode, setInitialGameRoomCode] = useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      const code = new URLSearchParams(window.location.search).get('gameRoom');
      return code ? code.trim().toUpperCase().slice(0, 12) : null;
    }
    return null;
  });
  const [initialKaraokeRoomCode, setInitialKaraokeRoomCode] = useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      const code = new URLSearchParams(window.location.search).get('karaokeRoom');
      return code ? code.trim().toUpperCase().slice(0, 12) : null;
    }
    return null;
  });
  const [activeLang, setActiveLang] = useState<'EN' | 'CN' | 'TH'>('EN');
  const [askWord, setAskWord] = useState<string | null>(null);
  const [askPdfUrl, setAskPdfUrl] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [showLogin, setShowLogin] = useState(false);
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [isTutorialActive, setIsTutorialActive] = useState<boolean>(false);
  const [hasStarted, setHasStarted] = useState(false);
  const [showInstallPrompt, setShowInstallPrompt] = useState(false);
  const [loginPromptState, setLoginPromptState] = useState<'pending' | 'prompting' | 'done'>('pending');
  const [uiScale, setUiScale] = useState(1);
  const [showLearningPlan, setShowLearningPlan] = useState(false);
  const [botMessage, setBotMessage] = useState<string | null>(null);
  const botMessageTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const [recorderOpenTrigger, setRecorderOpenTrigger] = useState(0);
  const [isRecorderActive, setIsRecorderActive] = useState(false);
  const [mobileCamOpenTrigger, setMobileCamOpenTrigger] = useState(0);
  const [isMobileCamActive, setIsMobileCamActive] = useState(false);
  const [isCallSessionLive, setIsCallSessionLive] = useState(false);
  const [showStandaloneSubtitles, setShowStandaloneSubtitles] = useState(false);
  const [snipOpenTrigger, setSnipOpenTrigger] = useState(0);
  const navScrollRef = useRef<HTMLDivElement | null>(null);
  const [navCanScrollLeft, setNavCanScrollLeft] = useState(false);
  const [navCanScrollRight, setNavCanScrollRight] = useState(false);

  const updateNavScrollState = useCallback(() => {
    const el = navScrollRef.current;
    if (!el) return;
    setNavCanScrollLeft(el.scrollLeft > 4);
    setNavCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, []);

  useEffect(() => {
    const raf = window.requestAnimationFrame(updateNavScrollState);
    window.addEventListener('resize', updateNavScrollState);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', updateNavScrollState);
    };
  }, [updateNavScrollState, currentUser?.email]);

  useEffect(() => {
    const el = navScrollRef.current;
    if (!el) return;
    const activeBtn = el.querySelector<HTMLElement>(`[data-nav-id="${activeTab}"]`);
    if (activeBtn) {
      activeBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    }
    const timer = window.setTimeout(updateNavScrollState, 250);
    return () => window.clearTimeout(timer);
  }, [activeTab, updateNavScrollState]);

  const scrollNavBy = (delta: number) => {
    navScrollRef.current?.scrollBy({ left: delta, behavior: 'smooth' });
  };

  const [dueWordbookCount, setDueWordbookCount] = useState<number>(() =>
    getDueWordCount(normalizeWordbookLang('EN'))
  );

  useEffect(() => {
    const updateDueCount = () => {
      setDueWordbookCount(getDueWordCount(normalizeWordbookLang(activeLang)));
    };
    updateDueCount();
    window.addEventListener('wordbook_updated', updateDueCount);
    const interval = setInterval(updateDueCount, 60000);
    return () => {
      window.removeEventListener('wordbook_updated', updateDueCount);
      clearInterval(interval);
    };
  }, [activeLang, currentUser?.uid]);

  useEffect(() => {
    document.documentElement.style.fontSize = `${uiScale * 16}px`;
  }, [uiScale]);

  const speak = (text: string) => {
    playThaiTTS(text);
    setBotMessage(text);
    if (botMessageTimeoutRef.current) clearTimeout(botMessageTimeoutRef.current);
    // Keep message visible for reading time (roughly 150ms per character, min 4s, max 15s)
    const duration = Math.min(Math.max(4000, text.length * 150), 15000);
    botMessageTimeoutRef.current = setTimeout(() => {
      setBotMessage(null);
    }, duration);
  };

  const handleStart = () => {
    setHasStarted(true);
    speak('ขอให้สนุกกับการเรียนครับ');
  };

  const handleLanguageSelect = (code: 'EN' | 'CN' | 'TH') => {
    setActiveLang(code);
  };

  useEffect(() => {
    const handleBeforeInstallPrompt = (e: any) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };
    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    };
  }, []);

  const handleRequestLogin = () => {
    if (!sessionStorage.getItem('installPromptShown')) {
      setShowInstallPrompt(true);
      sessionStorage.setItem('installPromptShown', 'true');
    } else {
      setShowLogin(true);
    }
  };

  useEffect(() => {
    if (loginPromptState === 'prompting') {
      handleRequestLogin();
    }
  }, [loginPromptState]);

  useEffect(() => {
    installGlobalErrorListeners();
    trackFunnelEvent('visit');
  }, []);

  useEffect(() => {
    if (!hasStarted) return;
    const featureMap: Record<string, AnalyticsFeatureKey> = {
      call: 'call',
      cinema: 'cinema',
      karaoke: 'karaoke',
      mocktests: 'mocktests',
      reading: 'reading',
      study_hub: 'wordbook',
      translate: 'translate',
      lessons: 'lessons',
      flashcards: 'flashcards',
      vocab: 'vocab',
      vocab_exam: 'vocab',
      vocab_games: 'vocab',
      exams: 'exams',
      exercises: 'exams',
    };
    const mapped = featureMap[activeTab];
    if (mapped) {
      trackFunnelEvent('feature_use', mapped);
    }
  }, [activeTab, hasStarted]);

  useEffect(() => {
    let sessionUnsubscribe: (() => void) | undefined;
    
    const unsubscribe = initAuth(
      (user) => {
        trackFunnelEvent('login');
        setCurrentUser({
          uid: user.uid,
          name: user.displayName || user.email?.split('@')[0] || 'User',
          email: user.email || '',
          photoURL: user.photoURL,
          isSubscribed: false,
        });
        syncByokKeyWithFirestore(user.uid).then(() => {
          setHasByok(hasActiveByokKey());
        });
        syncByokDailyUsageWithFirestore().catch(() => {});
        resetWordbookMemoryCache();
        resetReadingMemoryCache();
        syncWordbookWithFirestore(true).catch((e) => console.warn('Sync wordbook:', e));
        syncReadingProgressWithFirestore(true).catch((e) => console.warn('Sync reading:', e));
        syncCustomArticlesWithFirestore(true).catch((e) => console.warn('Sync custom reading:', e));
        
        sessionUnsubscribe = listenToUserSession(user, async () => {
          await showAlert({
            title: 'มีการเข้าสู่ระบบจากอุปกรณ์อื่น',
            message: 'บัญชีนี้ถูกเข้าสู่ระบบจากอุปกรณ์อื่น ระบบจะทำการออกจากระบบโดยอัตโนมัติ',
            tone: 'warning',
          });
          await logout();
        });
      },
      () => {
        setCurrentUser(null);
        clearSubscriptionCache();
        clearLocalByokSession();
        setHasByok(false);
        resetWordbookMemoryCache();
        resetReadingMemoryCache();
        if (sessionUnsubscribe) {
          sessionUnsubscribe();
          sessionUnsubscribe = undefined;
        }
      }
    );
    return () => {
      unsubscribe();
      if (sessionUnsubscribe) sessionUnsubscribe();
    };
  }, []);

  const [subState, setSubState] = useState<UserSubscriptionState | null>(null);
  const [showSubModal, setShowSubModal] = useState(false);
  const [subModalTab, setSubModalTab] = useState<'tiers' | 'lifetime' | 'topup'>('tiers');
  const [showByokModal, setShowByokModal] = useState(false);
  const [hasByok, setHasByok] = useState(hasActiveByokKey());

  const [tutorialOverrideKey, setTutorialOverrideKey] = useState<string | null>(null);
  const [tutorialModalLayer, setTutorialModalLayer] = useState<boolean>(false);
  const [tutorialCustomTopics, setTutorialCustomTopics] = useState<TutorialTopicOption[] | null>(null);
  const [subContextByTab, setSubContextByTab] = useState<Record<string, string | null>>({});
  const [isTutorialGlowActive, setIsTutorialGlowActive] = useState<boolean>(false);
  const tutorialGlowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const handleOpenSub = (e: any) => {
      if (e.detail?.tab) {
        setSubModalTab(e.detail.tab);
      } else {
        setSubModalTab('tiers');
      }
      setShowSubModal(true);
    };
    const handleOpenByok = () => {
      setShowByokModal(true);
    };
    const handleByokUpdated = () => {
      setHasByok(hasActiveByokKey());
    };

    const handleSwitchTab = (e: any) => {
      if (e.detail) setActiveTab(e.detail);
    };

    const handleRequestLoginEvent = () => {
      setShowLogin(true);
    };

    const handleTutorialContextChange = (e: Event) => {
      const detail = (e as CustomEvent<TutorialContextChangeDetail>).detail;
      if (!detail?.tab) return;
      setSubContextByTab((prev) =>
        prev[detail.tab] === detail.subContext ? prev : { ...prev, [detail.tab]: detail.subContext }
      );
    };

    const handleOpenTutorialGuide = (e: Event) => {
      const detail = (e as CustomEvent<OpenTutorialGuideDetail>).detail;
      if (!detail?.scriptKey || !TUTORIAL_SCRIPTS[detail.scriptKey]) return;
      setIsTutorialGlowActive(false);
      setTutorialOverrideKey(detail.scriptKey);
      setTutorialModalLayer(Boolean(detail.modalLayer));
      if (detail.topicKeys && detail.topicKeys.length > 0) {
        const mapped: TutorialTopicOption[] = detail.topicKeys
          .filter((k) => Boolean(TUTORIAL_SCRIPTS[k]))
          .map((k) => ({
            key: k,
            label: TUTORIAL_SCRIPTS[k].shortTitle || TUTORIAL_SCRIPTS[k].pageTitle,
            group: TUTORIAL_SCRIPTS[k].group === 'header' ? 'header' : 'page',
          }));
        setTutorialCustomTopics(mapped);
      } else {
        setTutorialCustomTopics(null);
      }
      setIsTutorialActive(true);
    };

    window.addEventListener('open-subscription-modal', handleOpenSub);
    window.addEventListener('open_subscription_modal', handleOpenSub);
    window.addEventListener('open-byok-modal', handleOpenByok);
    window.addEventListener('byok_key_updated', handleByokUpdated);
    window.addEventListener('switch-tab', handleSwitchTab);
    window.addEventListener('request-login-modal', handleRequestLoginEvent);
    window.addEventListener(TUTORIAL_CONTEXT_EVENT, handleTutorialContextChange);
    window.addEventListener(OPEN_TUTORIAL_EVENT, handleOpenTutorialGuide);
    return () => {
      window.removeEventListener('open-subscription-modal', handleOpenSub);
      window.removeEventListener('open_subscription_modal', handleOpenSub);
      window.removeEventListener('open-byok-modal', handleOpenByok);
      window.removeEventListener('byok_key_updated', handleByokUpdated);
      window.removeEventListener('switch-tab', handleSwitchTab);
      window.removeEventListener('request-login-modal', handleRequestLoginEvent);
      window.removeEventListener(TUTORIAL_CONTEXT_EVENT, handleTutorialContextChange);
      window.removeEventListener(OPEN_TUTORIAL_EVENT, handleOpenTutorialGuide);
    };
  }, []);

  useEffect(() => {
    let isMounted = true;
    async function initSub() {
      const s = await loadUserSubscription();
      if (isMounted) setSubState(s);
    }
    initSub();

    const handleSubUpdated = (e: any) => {
      if (e.detail) {
        setSubState({ ...e.detail });
      } else {
        loadUserSubscription().then(s => { if (isMounted) setSubState(s); });
      }
    };

    window.addEventListener('subscription_updated', handleSubUpdated);
    return () => {
      isMounted = false;
      window.removeEventListener('subscription_updated', handleSubUpdated);
    };
  }, [currentUser]);

  const currentTierConfig = subState ? TIER_CONFIGS[subState.tier] : TIER_CONFIGS.FREE;
  const hasLifetimeAllPages = Boolean(subState?.lifetimeAllPages);
  const hasLifetimeByok = Boolean(subState?.lifetimeByokUnlimited);
  const isFreeTier = !subState || subState.tier === 'FREE';
  const hasFullPageAccess = !isFreeTier || hasLifetimeAllPages;
  const isTabAllowedByTier = hasLifetimeAllPages || currentTierConfig.allowedTabs.includes(activeTab);

  // Free tier can access lessons (คลังศัพท์), flashcards, vocab (คัดศัพท์), vocab_exam (สอบศัพท์), and vocab_games (เกมคำศัพท์) in both CN and EN!
  // Only mocktests (ระบบจำลองสอบ) and exercises (บทเรียน)/exams (ข้อสอบ) in English (EN) require a paid plan or lifetimeAllPages.
  const isLanguageAllowedForFree = hasFullPageAccess || activeLang === 'CN' || (activeTab !== 'exercises' && activeTab !== 'exams');

  const isSuperAdmin = isSuperAdminEmail(currentUser?.email);
  const isAdmin = isAdminEmail(currentUser?.email);

  // For Super Admin (Owner): simulate exact restrictions of selected tier in Owner Simulator.
  // Regular admins retain full access; normal users unlock via any paid plan, Testing trial, or lifetimeAllPages.
  const canAccessPremiumPages = isSuperAdmin ? hasFullPageAccess : (isAdmin || hasFullPageAccess);

  const isNavTabLocked = (tabId: string) => {
    if (tabId === 'admin' || tabId === 'placement') return false;
    const tabAllowed = hasLifetimeAllPages || currentTierConfig.allowedTabs.includes(tabId);
    const langAllowed = hasFullPageAccess || activeLang === 'CN' || (tabId !== 'exercises' && tabId !== 'exams');
    return isSuperAdmin ? (!tabAllowed || !langAllowed) : (!isAdmin && (!tabAllowed || !langAllowed));
  };

  // One-time dismissible first-visit Welcome Card inviting new learners to the free 30-question placement pre-test
  useEffect(() => {
    if (
      !hasStarted ||
      activeTab === 'placement' ||
      showInstallPrompt ||
      showLogin ||
      isTutorialActive ||
      showSubModal ||
      showByokModal ||
      isPlacementWelcomeDismissed() ||
      hasAnyLocalPlacementAttempt(currentUser?.uid)
    ) {
      return;
    }

    const timer = window.setTimeout(() => {
      if (
        !isPlacementWelcomeDismissed() &&
        !hasAnyLocalPlacementAttempt(currentUser?.uid)
      ) {
        setShowPlacementWelcome(true);
      }
    }, 900);

    return () => window.clearTimeout(timer);
  }, [
    hasStarted,
    activeTab,
    showInstallPrompt,
    showLogin,
    isTutorialActive,
    showSubModal,
    showByokModal,
    currentUser?.uid,
  ]);

  const isTabLocked = isNavTabLocked(activeTab);

  // Subtle 10-second glow nudge on first visit to each tab (no auto-popup ever)
  useEffect(() => {
    if (tutorialGlowTimerRef.current) {
      clearTimeout(tutorialGlowTimerRef.current);
      tutorialGlowTimerRef.current = null;
    }

    if (!hasStarted || isTabLocked || activeTab === 'chat' || activeTab === 'admin') {
      setIsTutorialGlowActive(false);
      return;
    }

    if (!hasVisitedTutorialTab(activeTab)) {
      markTutorialTabVisited(activeTab);
      setIsTutorialGlowActive(true);
      tutorialGlowTimerRef.current = setTimeout(() => {
        setIsTutorialGlowActive(false);
        tutorialGlowTimerRef.current = null;
      }, 10000);
    } else {
      setIsTutorialGlowActive(false);
    }

    return () => {
      if (tutorialGlowTimerRef.current) {
        clearTimeout(tutorialGlowTimerRef.current);
        tutorialGlowTimerRef.current = null;
      }
    };
  }, [activeTab, hasStarted, isTabLocked]);

  // Resolve current page's context-aware tutorial script & switcher topics
  const resolvedTutorial = resolveTutorialTopics(
    isTabLocked ? 'locked' : activeTab,
    activeLang,
    subContextByTab[activeTab]
  );
  const activeTutorialKey = tutorialOverrideKey || resolvedTutorial.defaultKey;
  const activeTutorialScript = TUTORIAL_SCRIPTS[activeTutorialKey];
  const activeTutorialTopics = tutorialCustomTopics || resolvedTutorial.topics;

  // Auto-close modal-layer tutorial if the owning modal closes or navigates away
  useEffect(() => {
    if (!isTutorialActive || !tutorialModalLayer) return;
    const isSubGuide = Boolean(tutorialOverrideKey?.startsWith('modal_subscription'));
    const isByokGuide = Boolean(tutorialOverrideKey?.startsWith('modal_byok'));
    const isPlanGuide = Boolean(tutorialOverrideKey?.startsWith('modal_learning_plan'));

    const ownerClosed =
      (isSubGuide && !showSubModal) ||
      (isByokGuide && !showByokModal) ||
      (isPlanGuide && !showLearningPlan) ||
      (!showSubModal && !showByokModal && !showLearningPlan);

    if (ownerClosed) {
      setIsTutorialActive(false);
      setTutorialOverrideKey(null);
      setTutorialModalLayer(false);
      setTutorialCustomTopics(null);
    }
  }, [
    isTutorialActive,
    tutorialModalLayer,
    tutorialOverrideKey,
    showSubModal,
    showByokModal,
    showLearningPlan,
  ]);

  const handleInstallClick = async () => {
    if (!deferredPrompt) {
      await showAlert({
        title: 'การติดตั้งแอปพลิเคชัน',
        message: "เบราว์เซอร์นี้ไม่รองรับการติดตั้งแอปโดยตรงผ่านปุ่มนี้ หรือคุณได้ติดตั้งแอปนี้แล้ว (หากใช้งาน iOS/Safari ให้กดปุ่ม Share ที่แถบด้านล่างแล้วเลือก 'Add to Home Screen' แทน)",
        tone: 'info',
      });
      return;
    }
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    console.log(`User response to install prompt: ${outcome}`);
    setDeferredPrompt(null);
  };

  const handleAskAI = (word: string) => { setAskWord(word); setActiveTab('call'); };
  const handleAskPDF = (url: string)  => { setAskPdfUrl(url); setActiveTab('call'); };

  return (
    <div className="flex flex-col h-screen overflow-hidden bg-pattern">
      <UpdatePrompt />
      <InAppBrowserOverlay />
      <AIAssistantContext />

      {/* ── BOT MESSAGE OVERLAY ── */}
      <AnimatePresence>
        {botMessage && (
          <motion.div
            initial={{ opacity: 0, y: 20, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.95 }}
            className="fixed bottom-24 left-1/2 -translate-x-1/2 z-[100] max-w-md w-[90%] md:w-auto"
          >
            <div className="bg-white/95 backdrop-blur-md shadow-2xl rounded-2xl p-4 border border-indigo-100 flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-gradient-to-br from-indigo-500 to-purple-600 flex items-center justify-center shrink-0 shadow-inner">
                <Sparkles size={20} className="text-white" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-indigo-900 mb-1">AG Bot</h3>
                <p className="text-sm text-gray-700 leading-relaxed">{botMessage}</p>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── LEARNING PLAN MODAL ── */}
      <AnimatePresence>
        {showLearningPlan && (
          <LearningPlanModal
            onClose={() => setShowLearningPlan(false)}
            activeLang={activeLang}
            onNavigate={setActiveTab}
            onSelectLang={handleLanguageSelect}
          />
        )}
      </AnimatePresence>

      {/* ── HEADER ── */}
      <header
        className="relative z-10 shrink-0 flex flex-wrap items-center justify-between px-3 sm:px-5 md:px-8 glass py-2 gap-2"
        style={{ minHeight: 64, borderBottom: '1px solid rgba(124,58,237,0.12)', borderRadius: 0 }}
      >
        {/* Logo */}
        <motion.div
          className="flex items-center gap-2.5 cursor-default select-none"
          whileHover={{ scale: 1.02 }}
        >
          <div
            className="w-8 h-8 rounded-xl flex items-center justify-center shadow-md"
            style={{ background: 'linear-gradient(135deg, #7c3aed, #5b21b6)' }}
          >
            <Sparkles size={16} className="text-white" />
          </div>
          <span className="text-lg font-bold gradient-text tracking-tight hidden sm:inline">Polyglot AI</span>
          <span className="badge badge-gold hidden md:inline-flex">Beta</span>
          <RealtimeClock />
        </motion.div>

        {/* Right controls */}
        <div className="flex flex-wrap items-center justify-end gap-1.5 sm:gap-2 ml-auto">
          {/* Subscription & Wallet Button */}
          <button
            id="btn-subscription-topup"
            onClick={() => setShowSubModal(true)}
            className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-600 hover:to-amber-700 text-white text-xs font-bold shadow-sm transition-all hover:scale-105"
            title="ดูแพ็กเกจสมาชิกและกระเป๋าเครดิต"
          >
            <Crown size={14} className="text-amber-200" />
            <div className="flex flex-col items-start">
              <span className="flex items-center gap-1">
                {isSuperAdminEmail(currentUser?.email)
                  ? (subState?.tier === 'ULTRA' ? 'Owner VIP' : `${currentTierConfig.name} (Owner)`)
                  : isAdminEmail(currentUser?.email)
                  ? 'Starter Plan (Admin)'
                  : subState?.tier === 'FREE' && hasLifetimeAllPages
                  ? (hasLifetimeByok ? 'ตลอดชีพครบชุด' : 'ตลอดชีพ (ทุกหน้า)')
                  : currentTierConfig.name}
                {subState?.billingCycle === 'annual' &&
                  (subState.tier === 'STARTER' || subState.tier === 'BASIC' || subState.tier === 'PLUS') && (
                    <span className="px-1 py-0.2 rounded bg-white/20 text-[9px] font-extrabold">รายปี</span>
                  )}
                {subState?.tier !== 'FREE' && (hasLifetimeAllPages || hasLifetimeByok) && (
                  <span className="px-1 py-0.2 rounded bg-emerald-400/25 text-emerald-100 text-[9px] font-extrabold">
                    +ตลอดชีพ
                  </span>
                )}
              </span>
              {subState?.expiresAt && subState.tier !== 'FREE' ? (
                <span className="text-[9px] text-amber-100 flex items-center gap-1 font-mono">
                  {isSuperAdminEmail(currentUser?.email) ? (
                    subState.tier === 'ULTRA' ? (
                      <span>ตลอดชีพ</span>
                    ) : (
                      <>
                        <Timer size={10} />
                        <CountdownTimer expiresAt={subState.expiresAt} onExpire={() => loadUserSubscription().then(setSubState)} />
                      </>
                    )
                  ) : isAdminEmail(currentUser?.email) ? (
                    <span>ตลอดชีพ</span>
                  ) : (
                    <>
                      <Timer size={10} />
                      <CountdownTimer expiresAt={subState.expiresAt} onExpire={() => loadUserSubscription().then(setSubState)} />
                    </>
                  )}
                </span>
              ) : (hasLifetimeAllPages || hasLifetimeByok) ? (
                <span className="text-[9px] text-amber-100 font-semibold">
                  {hasLifetimeAllPages && hasLifetimeByok
                    ? 'ปลดล็อกทุกหน้า + BYOK ตลอดชีพ'
                    : hasLifetimeAllPages
                    ? 'ปลดล็อกทุกหน้าตลอดชีพ'
                    : 'BYOK คอลไม่อั้นตลอดชีพ'}
                </span>
              ) : null}
            </div>
            <div className="h-3.5 w-px bg-white/30" />
            <Zap size={14} className="text-amber-200" />
            <span>{subState ? getTotalCredits(subState) : 0} เครดิต</span>
          </button>

          {/* BYOK (Bring Your Own Key) Button */}
          {(() => {
            const isRegularAdmin = isAdminEmail(currentUser?.email) && !isSuperAdminEmail(currentUser?.email);
            const byokRates = getByokCallRates(subState?.tier, isRegularAdmin, hasLifetimeByok);
            const activeLabel = hasLifetimeByok
              ? 'BYOK ตลอดชีพ: โทรฟรีไม่อั้น'
              : byokRates.isCallUnlimited
              ? 'BYOK: โทรฟรีไม่อั้น'
              : `BYOK: ${formatByokCallRateShort(byokRates)}`;
            return (
              <button
                id="btn-byok-settings"
                onClick={() => setShowByokModal(true)}
                className={`flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl text-xs font-bold shadow-sm transition-all hover:scale-105 ${
                  currentUser && hasByok
                    ? 'bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white border border-emerald-400/40'
                    : 'bg-white hover:bg-slate-50 text-slate-700 border border-slate-300'
                }`}
                title="ตั้งค่า Gemini API Key ส่วนตัว (BYOK) — ต้องเข้าสู่ระบบด้วย Google ก่อนใช้งาน"
              >
                <Key size={14} className={currentUser && hasByok ? "text-emerald-200" : "text-indigo-600"} />
                <div className="flex flex-col items-start text-left">
                  <span className="hidden sm:inline">
                    {currentUser && hasByok ? activeLabel : 'ใส่ API Key (BYOK)'}
                  </span>
                  <span className="sm:hidden">
                    {currentUser && hasByok ? 'BYOK' : 'API Key'}
                  </span>
                </div>
                {currentUser && hasByok && (
                  <span className="w-2 h-2 rounded-full bg-emerald-300 animate-pulse shrink-0" />
                )}
              </button>
            );
          })()}

          {/* PWA Install Button */}
          <button
            onClick={handleInstallClick}
            className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg bg-gradient-to-r from-indigo-500 to-purple-600 text-white text-xs font-bold shadow-sm hover:shadow-md transition-all hover:scale-105 hidden sm:flex"
            title="ติดตั้งแอปพลิเคชันแบบ PWA"
          >
            <Download size={14} />
            <span>ติดตั้งแอป</span>
          </button>
          
          {/* Language selector */}
          <div id="lang-selector" className="flex items-center gap-1 rounded-xl p-1 transition-all duration-500" style={{ background: 'var(--c-surface-2)', border: '1px solid var(--c-border-soft)' }}>
            {[
              { code: 'EN', flag: '🇬🇧' },
              { code: 'CN', flag: '🇨🇳' },
            ].map(({ code, flag }) => (
              <button
                key={code}
                onClick={() => handleLanguageSelect(code as any)}
                className="text-xs font-semibold px-2.5 py-1.5 rounded-lg transition-all duration-200"
                style={activeLang === code
                  ? { background: 'linear-gradient(135deg,#7c3aed,#5b21b6)', color: 'white', boxShadow: '0 2px 8px rgba(124,58,237,0.35)' }
                  : { color: 'var(--c-text-muted)' }
                }
              >
                {flag} {code}
              </button>
            ))}
          </div>

          {/* Top-Bar Gemini AI Guide Trigger & Live Overlay */}
          <GeminiAiGuideWidget
            currentUser={currentUser}
            subscription={subState}
            hasByok={hasByok}
            activeTab={activeTab}
            activeLang={activeLang}
            dueWordbookCount={dueWordbookCount}
            openModals={[
              ...(showLearningPlan ? ['learning_plan'] : []),
              ...(showSubModal ? ['subscription'] : []),
              ...(showByokModal ? ['byok'] : []),
              ...(isTutorialActive ? ['tutorial'] : []),
              ...(showStandaloneSubtitles ? ['standalone_subtitles'] : []),
            ]}
            onRequestLogin={handleRequestLogin}
            onOpenSubscription={(tab) => {
              setSubModalTab(tab === 'lifetime' ? 'lifetime' : tab === 'credits' ? 'topup' : 'tiers');
              setShowSubModal(true);
            }}
            onOpenByok={() => setShowByokModal(true)}
            onSubscriptionUpdated={(next) => {
              setSubState({ ...next });
              window.dispatchEvent(new CustomEvent('subscription_updated', { detail: next }));
            }}
            onNavigateTab={(tabId) => {
              if (tabId === 'admin') {
                return { ok: false, message: 'ไม่อนุญาตให้สั่งเปิดหน้าผู้ดูแลระบบผ่านผู้ช่วยผู้ใช้ทั่วไป' };
              }
              setActiveTab(tabId);
              return { ok: true, message: `สลับไปยังหน้า ${tabId} เรียบร้อยแล้ว` };
            }}
            onSwitchLanguage={(lang) => {
              handleLanguageSelect(lang);
              return { ok: true, message: `สลับภาษาเป็น ${lang === 'CN' ? 'ภาษาจีน (CN)' : 'ภาษาอังกฤษ (EN)'} แล้ว` };
            }}
            onOpenModal={(modal) => {
              if (modal === 'learning_plan') {
                setShowLearningPlan(true);
                return { ok: true, message: 'เปิดหน้าต่างวางแผนการเรียนแล้ว' };
              }
              if (modal === 'subscription') {
                setSubModalTab('tiers');
                setShowSubModal(true);
                return { ok: true, message: 'เปิดหน้าต่างแพ็กเกจและเครดิตแล้ว' };
              }
              if (modal === 'byok') {
                setShowByokModal(true);
                return { ok: true, message: 'เปิดหน้าตั้งค่า API Key (BYOK) แล้ว' };
              }
              if (modal === 'tutorial') {
                setIsTutorialActive(true);
                return { ok: true, message: 'เปิดคู่มือแนะนำการใช้งานแล้ว' };
              }
              if (modal === 'standalone_subtitles') {
                setShowStandaloneSubtitles(true);
                return { ok: true, message: 'เปิดหน้าต่างใส่ซับวิดีโอแล้ว' };
              }
              if (modal === 'close_all') {
                setShowLearningPlan(false);
                setShowSubModal(false);
                setShowByokModal(false);
                setIsTutorialActive(false);
                setShowStandaloneSubtitles(false);
                return { ok: true, message: 'ปิดหน้าต่างทั้งหมดแล้ว' };
              }
              return { ok: false, message: `ไม่รู้จักหน้าต่าง ${modal}` };
            }}
          />

          {/* Learning Plan Button */}
          <button 
            id="btn-study-plan"
            onClick={() => setShowLearningPlan(true)}
            className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl bg-white border border-indigo-200 text-indigo-700 text-xs font-bold shadow-sm hover:bg-indigo-50 transition-all hover:scale-105"
            title="วางแผนการเรียน — โค้ชรายวันและแผนที่เส้นทาง"
          >
            <Calendar size={14} />
            <span className="hidden sm:inline">วางแผนการเรียน</span>
            <span className="sm:hidden">วางแผน</span>
          </button>

          {/* Interactive Tutorial Trigger Button */}
          {activeTab !== 'chat' && (
            <button
              id="btn-tutorial-guide"
              onClick={() => {
                setIsTutorialGlowActive(false);
                if (tutorialGlowTimerRef.current) {
                  clearTimeout(tutorialGlowTimerRef.current);
                  tutorialGlowTimerRef.current = null;
                }
                setTutorialOverrideKey(null);
                setTutorialModalLayer(false);
                setTutorialCustomTopics(null);
                setIsTutorialActive(true);
              }}
              className={`flex items-center gap-1.5 text-xs font-black px-2 sm:px-3 py-1.5 rounded-xl transition-all bg-gradient-to-r from-amber-400 to-orange-500 hover:from-amber-300 hover:to-orange-400 text-slate-950 shadow-md shadow-amber-500/20 hover:scale-105 cursor-pointer whitespace-nowrap shrink-0 ${
                isTutorialGlowActive ? 'tutorial-nudge-glow' : ''
              }`}
              title="เปิดโหมดแนะนำการใช้งานแบบอินเทอร์แอคทีฟ"
            >
              <Bot size={15} /> <span className="hidden sm:inline">แนะนำการใช้งาน</span><span className="sm:hidden">แนะนำ</span>
            </button>
          )}

          {/* Creator & Video Subtitle Studio Buttons (Desktop Recorder / iPad-Mobile Camera / AI Video Subtitles) */}
          <div className="flex items-center gap-1.5">
            <button
              id="btn-promo-recorder"
              onClick={() => setRecorderOpenTrigger((n) => n + 1)}
              className={`flex items-center gap-1.5 text-xs font-bold px-2.5 sm:px-3 py-1.5 rounded-xl transition-all whitespace-nowrap shrink-0 shadow-sm cursor-pointer ${
                isRecorderActive
                  ? 'bg-red-600 hover:bg-red-700 text-white'
                  : 'bg-slate-900 hover:bg-slate-800 text-white'
              }`}
              title="สตูดิโออัดคลิปบนคอมพิวเตอร์ (อัดหน้าจอ + เสียงแอป + ไมค์ + กล้องวงกลม)"
            >
              <Video size={14} className={isRecorderActive ? 'text-red-200' : 'text-red-400'} />
              <span className="hidden md:inline">
                {isRecorderActive ? 'กำลังอัด (คอม)' : 'อัดคลิป (คอม)'}
              </span>
              <span className="md:hidden">
                {isRecorderActive ? 'อัดอยู่' : 'อัดคอม'}
              </span>
            </button>

            <button
              id="btn-mobile-camera-mode"
              onClick={() => setMobileCamOpenTrigger((n) => n + 1)}
              className={`flex items-center gap-1.5 text-xs font-bold px-2.5 sm:px-3 py-1.5 rounded-xl transition-all whitespace-nowrap shrink-0 shadow-sm cursor-pointer ${
                isMobileCamActive
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  : 'bg-sky-700 hover:bg-sky-800 text-white'
              }`}
              title="โหมดกล้องอัดคลิปสำหรับ iPad / โทรศัพท์มือถือ (เปิดเฉพาะกล้องวงกลม — อัดหน้าจอและเปิดไมค์จากเครื่องเองเท่านั้น)"
            >
              <Smartphone size={14} className="text-sky-200" />
              <span className="hidden md:inline">
                {isMobileCamActive ? 'กล้อง iPad/มือถือ เปิดอยู่' : 'กล้อง iPad/มือถือ'}
              </span>
              <span className="md:hidden">กล้องมือถือ</span>
            </button>

            <button
              id="btn-standalone-subtitles"
              onClick={() => setShowStandaloneSubtitles(true)}
              className="flex items-center gap-1.5 text-xs font-bold px-2.5 sm:px-3 py-1.5 rounded-xl transition-all whitespace-nowrap shrink-0 shadow-sm bg-indigo-700 hover:bg-indigo-800 text-white cursor-pointer"
              title="โยนไฟล์วิดีโอใดก็ได้เข้ามาใส่ซับไตเติ้ล (ฟรีบนเครื่อง 0 เครดิต หรือ Gemini AI 5 เครดิต)"
            >
              <Captions size={14} className="text-sky-300" />
              <span className="hidden sm:inline">ใส่ซับวิดีโอ</span>
              <span className="sm:hidden">ใส่ซับ</span>
            </button>

            {/* Box/Lasso-to-Translate Trigger in Top Header (Locked with professional notice on Exam/Mock Test tabs) */}
            {(() => {
              const isSnipExamLocked = ['placement', 'mocktests', 'vocab_exam'].includes(activeTab);
              return (
                <button
                  id="btn-screen-snip-translate"
                  type="button"
                  data-snip-ui="true"
                  onClick={() => setSnipOpenTrigger((n) => n + 1)}
                  className={`flex items-center gap-1.5 text-xs font-bold px-2.5 sm:px-3 py-1.5 rounded-xl transition-all whitespace-nowrap shrink-0 shadow-sm cursor-pointer ${
                    isSnipExamLocked
                      ? 'bg-slate-100 hover:bg-amber-50 text-slate-500 hover:text-amber-700 border border-slate-200 hover:border-amber-300'
                      : 'bg-sky-600 hover:bg-sky-700 text-white'
                  }`}
                  title={
                    isSnipExamLocked
                      ? 'ปิดใช้งานชั่วคราวในหน้าจำลองสอบและหน้าทดสอบ เพื่อวัดความรู้ความสามารถที่แท้จริง'
                      : 'วาดกรอบหรือวงคำเพื่อสกัดข้อความและแปลฟรีทันทีจากหน้าจอ (Alt+T)'
                  }
                >
                  {isSnipExamLocked ? (
                    <Lock size={13} className="text-amber-600" />
                  ) : (
                    <Crop size={14} className="text-sky-100" />
                  )}
                  <span className="hidden sm:inline">
                    {isSnipExamLocked ? 'ล็อกแปลกรอบ' : 'วาดกรอบแปล'}
                  </span>
                  <span className="sm:hidden">{isSnipExamLocked ? 'ล็อกแปล' : 'แปลกรอบ'}</span>
                </button>
              );
            })()}
          </div>

          {/* Auth */}
          {currentUser ? (
            <div className="flex items-center gap-2">
              <NotificationCenterModal
                user={currentUser}
                subscription={subState}
                dueWordbookCount={dueWordbookCount}
                onOpenSubscription={() => {
                  setSubModalTab('tiers');
                  setShowSubModal(true);
                }}
                onNavigateTab={(tab) => setActiveTab(tab)}
              />
              <div className="flex items-center gap-2 text-xs font-semibold px-3 py-1.5 rounded-xl bg-indigo-50 border border-indigo-100 text-indigo-700 shadow-xs">
                {currentUser.photoURL ? (
                  <img
                    src={currentUser.photoURL}
                    alt={currentUser.name}
                    className="w-6 h-6 rounded-full object-cover border border-indigo-200"
                  />
                ) : (
                  <UserCircle size={18} className="text-indigo-600" />
                )}
                <span className="max-w-[110px] truncate">{currentUser.name}</span>
                {isAdminEmail(currentUser.email) && (
                  <span className={`ml-1 px-1.5 py-0.5 font-bold text-[10px] rounded border ${
                    isSuperAdminEmail(currentUser.email)
                      ? 'bg-amber-100 text-amber-900 border-amber-300 shadow-xs'
                      : 'bg-purple-100 text-purple-800 border-purple-200'
                  }`}>
                    {isSuperAdminEmail(currentUser.email) ? 'Owner' : 'Admin'}
                  </span>
                )}
              </div>
              <button
                onClick={async () => {
                  clearLocalByokSession();
                  setHasByok(false);
                  await logout();
                  setCurrentUser(null);
                }}
                className="p-2 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-xl transition-all"
                title="ออกจากระบบ"
              >
                <LogOut size={16} />
              </button>
            </div>
          ) : (
            <motion.button
              id="btn-login"
              whileHover={{ scale: 1.03 }} whileTap={{ scale: 0.97 }}
              onClick={handleRequestLogin}
              className="btn-primary text-sm !px-4 !py-2 !rounded-xl"
            >
              เข้าสู่ระบบ
            </motion.button>
          )}
        </div>
      </header>

      {/* ── MAIN ── */}
      <main
        className={`flex-1 w-full pb-20 md:pb-0 ${
          activeTab === 'karaoke'
            ? 'overflow-hidden'
            : activeTab === 'call' && isCallSessionLive
            ? 'overflow-y-auto lg:overflow-hidden'
            : 'overflow-y-auto'
        }`}
      >
        <div
          className={`mx-auto w-full flex flex-col ${
            activeTab === 'karaoke'
              ? 'max-w-7xl p-2 sm:p-3 md:p-4 h-full overflow-hidden'
              : activeTab === 'call' && isCallSessionLive
              ? 'max-w-7xl p-2 sm:p-3 md:p-4 min-h-full lg:h-full lg:overflow-hidden'
              : activeTab === 'cinema'
              ? 'max-w-7xl p-2 sm:p-4 md:p-6 min-h-full'
              : 'max-w-5xl p-4 md:p-6 min-h-full'
          }`}
        >
          {isTabLocked ? (
            /* Locked Tab Overlay */
            (() => {
              const lockMeta = !isLanguageAllowedForFree
                ? {
                    title: 'บทเรียนและข้อสอบภาษาอังกฤษเปิดให้เฉพาะสมาชิก',
                    desc: 'แพ็กเกจฟรีใช้งานได้เฉพาะบทเรียนและข้อสอบภาษาจีน (CN) เท่านั้น อัปเกรดแพ็กเกจรายเดือน/รายปี (เริ่มต้น 69 บาท) หรือเลือกปลดล็อกทุกหน้าตลอดชีพ (1,390 บาท) เพื่อเข้าถึงเนื้อหาภาษาอังกฤษครบทั้งหมด',
                  }
                : activeTab === 'cinema'
                ? {
                    title: 'โรงหนังภาษา (เรียนจากคลิปสั้น หนัง การ์ตูน & MP4) เปิดให้เฉพาะสมาชิก',
                    desc: 'ฝึกฟังและพูดตามคลิปภาพยนตร์ การ์ตูน TED-Ed และไฟล์ MP4 พร้อมบทพูดสองภาษา ไฮไลต์คำแบบเรียลไทม์ โหมดปิดซับทายความหมาย และแคชชุมชนดูฟรี อัปเกรดแพ็กเกจ (เริ่มต้นเพียง 69 บาท / 30 วัน) หรือปลดล็อกทุกหน้าตลอดชีพ (1,390 บาท)',
                  }
                : activeTab === 'karaoke'
                ? {
                    title: 'คาราโอเกะฝึกภาษา (แปลเพลง YouTube & ซิงก์เนื้อร้อง) เปิดให้เฉพาะสมาชิก',
                    desc: 'ฝึกฟังและร้องตามเพลงจีน–อังกฤษพร้อมคำแปลไทย พินอิน และคลิกอธิบายคำศัพท์รายคำ อัปเกรดแพ็กเกจ (เริ่มต้นเพียง 69 บาท / 30 วัน) หรือปลดล็อกทุกหน้าตลอดชีพ (1,390 บาท) เพื่อใช้งานทันที',
                  }
                : activeTab === 'reading'
                ? {
                    title: 'อ่านข่าว & เรื่องสั้นพร้อม AI วิเคราะห์บทความ เปิดให้เฉพาะสมาชิก',
                    desc: 'ฝึกอ่านบทความภาษาจีนและอังกฤษพร้อมเสียงอ่าน คำแปลทีละประโยค ควิซทบทวน และวางบทความส่วนตัวให้ AI วิเคราะห์ได้ไม่สะดุด อัปเกรดแพ็กเกจ (เริ่มต้น 69 บาท) หรือปลดล็อกทุกหน้าตลอดชีพ (1,390 บาท)',
                  }
                : activeTab === 'study_hub'
                ? {
                    title: 'สมุดคำศัพท์ SRS & ประวัติการเรียน เปิดให้เฉพาะสมาชิก',
                    desc: 'ทบทวนคำศัพท์ที่บันทึกไว้ด้วยระบบ SRS ย้อนดูประวัติวิดีโอคอล และดาวน์โหลดสรุปการเรียนทั้งหมด — ระบบยังคงบันทึกประวัติและคำศัพท์ของคุณไว้เบื้องหลังตามปกติ และจะแสดงครบทั้งหมดทันทีเมื่ออัปเกรดแพ็กเกจ (เริ่มต้น 69 บาท) หรือปลดล็อกทุกหน้าตลอดชีพ (1,390 บาท)',
                  }
                : activeTab === 'mocktests'
                ? {
                    title: 'ระบบจำลองสอบเสมือนจริง (HSK & IELTS Mock Tests) เปิดให้เฉพาะสมาชิก',
                    desc: 'ฝึกทำข้อสอบจับเวลาเสมือนจริงครบทุกทักษะพร้อมระบบตรวจคะแนน AI อัปเกรดแพ็กเกจรายเดือน/รายปี (เริ่มต้น 69 บาท) หรือปลดล็อกทุกหน้าตลอดชีพ (1,390 บาท)',
                  }
                : {
                    title: 'ปลดล็อกฟีเจอร์นี้ด้วยแพ็กเกจสมาชิก',
                    desc: 'ฟีเจอร์นี้เปิดให้ใช้งานสำหรับสมาชิกแพ็กเกจรายเดือน/รายปี (เริ่มต้นเพียง 69 บาท / 30 วัน) หรือผู้ถือสิทธิ์ปลดล็อกทุกหน้าตลอดชีพ (1,390 บาท)',
                  };

              return (
                <div className="flex-1 flex flex-col items-center justify-center p-8 bg-white/85 backdrop-blur-md rounded-3xl border border-slate-200 text-center shadow-lg my-auto">
                  <div className="w-16 h-16 bg-amber-100 text-amber-700 rounded-3xl flex items-center justify-center mb-4 shadow-inner">
                    <Lock size={32} />
                  </div>
                  <h2 className="text-2xl font-black text-slate-800 mb-2 max-w-lg">
                    {lockMeta.title}
                  </h2>
                  <p className="text-sm text-slate-600 max-w-md mb-6 leading-relaxed">
                    {lockMeta.desc}
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-3">
                    <button
                      onClick={() => { setSubModalTab('tiers'); setShowSubModal(true); }}
                      className="px-6 py-3 bg-gradient-to-r from-amber-500 to-orange-600 text-white font-extrabold rounded-2xl shadow-lg hover:shadow-xl transition-all flex items-center gap-2 hover:scale-105 cursor-pointer"
                    >
                      <Crown size={18} /> ดูแพ็กเกจรายเดือน / รายปี
                    </button>
                    <button
                      onClick={() => { setSubModalTab('lifetime'); setShowSubModal(true); }}
                      className="px-5 py-3 bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 font-bold rounded-2xl shadow-sm transition-all flex items-center gap-2 cursor-pointer"
                    >
                      <Sparkles size={16} /> ดูแพ็กเกจตลอดชีพ
                    </button>
                  </div>
                </div>
              );
            })()
          ) : (
            <AnimatePresence mode="wait">
            {activeTab === 'placement' && (
              <motion.div key={`placement_${currentUser?.uid || 'guest'}`} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.22 }} className="h-full overflow-y-auto">
                <PlacementTestArea
                  activeLang={activeLang === 'CN' ? 'CN' : 'EN'}
                  currentUserId={currentUser?.uid ?? null}
                />
              </motion.div>
            )}
            {activeTab === 'lessons' && (
              <motion.div key={`lessons_${currentUser?.uid || 'guest'}`} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.22 }} className="h-full">
                <LessonsArea
                  activeLang={activeLang}
                  onAskAI={handleAskAI}
                  hasFullPageAccess={canAccessPremiumPages}
                  onOpenSubscription={(tab) => {
                    setSubModalTab(tab || 'tiers');
                    setShowSubModal(true);
                  }}
                />
              </motion.div>
            )}
            {activeTab === 'vocab' && (
              <motion.div key={`vocab_${currentUser?.uid || 'guest'}`} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.22 }} className="h-full">
                <VocabArea activeLang={activeLang} onAskAI={handleAskAI} />
              </motion.div>
            )}
            {activeTab === 'flashcards' && (
              <motion.div key={`flashcards_${currentUser?.uid || 'guest'}`} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.22 }} className="h-full">
                <FlashcardsArea activeLang={activeLang} onAskAI={handleAskAI} />
              </motion.div>
            )}
            {activeTab === 'vocab_exam' && (
              <motion.div key={`vocab_exam_${currentUser?.uid || 'guest'}`} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.22 }} className="h-full">
                <VocabExamArea activeLang={activeLang} onAskAI={handleAskAI} />
              </motion.div>
            )}
            {activeTab === 'vocab_games' && (
              <motion.div key={`vocab_games_${currentUser?.uid || 'guest'}`} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.22 }} className="h-full">
                <VocabGamesArea
                  activeLang={activeLang}
                  initialRoomCode={initialGameRoomCode}
                  onConsumedInitialRoom={() => setInitialGameRoomCode(null)}
                />
              </motion.div>
            )}
            {activeTab === 'translate' && (
              <motion.div key={`translate_${currentUser?.uid || 'guest'}`} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.22 }} className="h-full">
                <TranslatorArea
                  activeLang={activeLang}
                  onOpenByok={() => setShowByokModal(true)}
                  hasFullPageAccess={canAccessPremiumPages}
                  onOpenSubscription={(tab) => {
                    setSubModalTab(tab || 'tiers');
                    setShowSubModal(true);
                  }}
                />
              </motion.div>
            )}
            {activeTab === 'exercises' && (
              <motion.div key={`exercises_${currentUser?.uid || 'guest'}`} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.22 }} className="h-full">
                <ExercisesArea activeLang={activeLang} onAskPDF={handleAskPDF} />
              </motion.div>
            )}
            {activeTab === 'exams' && (
              <motion.div key={`exams_${currentUser?.uid || 'guest'}`} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.22 }} className="h-full">
                <ExamsArea activeLang={activeLang} onAskAI={handleAskAI} />
              </motion.div>
            )}
            {activeTab === 'mocktests' && (
              <motion.div key={`mocktests_${currentUser?.uid || 'guest'}`} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.22 }} className="h-full">
                <MockTestsTabArea activeLang={activeLang}
                  onAskAI={(msg) => {
                    setAskWord(msg);
                    setActiveTab('call');
                  }}
                />
              </motion.div>
            )}
            {activeTab === 'cinema' && (
              <div key={`cinema_${currentUser?.uid || 'guest'}`} className="h-full">
                <CinemaArea
                  activeLang={activeLang}
                  onAskAI={handleAskAI}
                  onNavigateTab={setActiveTab}
                  hasFullPageAccess={canAccessPremiumPages}
                  onOpenSubscription={(tab) => {
                    setSubModalTab(tab || 'tiers');
                    setShowSubModal(true);
                  }}
                />
              </div>
            )}
            {activeTab === 'karaoke' && (
              <div key={`karaoke_${currentUser?.uid || 'guest'}`} className="h-full">
                <KaraokeArea
                  activeLang={activeLang}
                  initialRoomCode={initialKaraokeRoomCode}
                  onConsumedInitialRoom={() => setInitialKaraokeRoomCode(null)}
                  hasFullPageAccess={canAccessPremiumPages}
                  onOpenSubscription={(tab) => {
                    setSubModalTab(tab || 'tiers');
                    setShowSubModal(true);
                  }}
                />
              </div>
            )}
            {activeTab === 'reading' && (
              <motion.div key={`reading_${currentUser?.uid || 'guest'}`} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.22 }} className="h-full">
                <ReadingArea activeLang={activeLang} onAskAI={handleAskAI} />
              </motion.div>
            )}
            {activeTab === 'study_hub' && (
              <motion.div key={`study_hub_${currentUser?.uid || 'guest'}`} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.22 }} className="h-full">
                <StudyHubArea activeLang={activeLang} userName={currentUser?.name} onNavigateTab={setActiveTab} onAskAI={handleAskAI} />
              </motion.div>
            )}
            {activeTab === 'community' && (
              <motion.div key={`community_${currentUser?.uid || 'guest'}`} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.22 }} className="h-full">
                <CommunityHubArea
                  currentUser={auth.currentUser}
                  activeLang={activeLang === 'CN' ? 'CN' : 'EN'}
                  onRequestLogin={handleRequestLogin}
                  initialRoomCode={initialCommunityRoomCode}
                  onConsumedInitialRoom={() => setInitialCommunityRoomCode(null)}
                  onJoinRoomInvite={(roomMode, roomCode) => {
                    const cleanCode = roomCode.trim().toUpperCase();
                    if (!cleanCode) return;
                    if (roomMode === 'karaoke_duet') {
                      setInitialKaraokeRoomCode(cleanCode);
                      setActiveTab('karaoke');
                    } else if (roomMode === 'game_arena') {
                      setInitialGameRoomCode(cleanCode);
                      setActiveTab('vocab_games');
                    } else {
                      setInitialCommunityRoomCode(cleanCode);
                      setActiveTab('community');
                    }
                  }}
                />
              </motion.div>
            )}
            {activeTab === 'contact' && (
              <motion.div key="contact" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.22 }} className="h-full">
                <ContactArea />
              </motion.div>
            )}
            {activeTab === 'admin' && isAdminEmail(currentUser?.email) && (
              <motion.div key="admin" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.22 }} className="h-full">
                <AdminDashboardArea />
              </motion.div>
            )}
          </AnimatePresence>
          )}

          {/* VideoCallArea: always mounted */}
          <div
            className={
              activeTab === 'call'
                ? isCallSessionLive
                  ? 'flex-1 min-h-0 flex flex-col lg:h-full lg:overflow-hidden'
                  : 'flex-1 h-full flex flex-col'
                : 'hidden'
            }
          >
            <VideoCallArea
              activeLang={activeLang}
              askWord={askWord}
              clearAskWord={() => setAskWord(null)}
              askPdfUrl={askPdfUrl}
              clearAskPdfUrl={() => setAskPdfUrl(null)}
              hasFullPageAccess={canAccessPremiumPages}
              onLiveCallActiveChange={setIsCallSessionLive}
              onOpenSubscription={(tab) => {
                setSubModalTab(tab || 'tiers');
                setShowSubModal(true);
              }}
            />
          </div>
        </div>
      </main>

      {/* ── BOTTOM NAV ── */}
      <nav
        className="fixed bottom-0 left-0 right-0 z-30 md:static md:w-full shrink-0 flex items-center glass"
        style={{
          height: 68,
          borderTop: '1px solid rgba(124,58,237,0.12)',
          borderRadius: 0,
        }}
      >
        {navCanScrollLeft && (
          <button
            type="button"
            onClick={() => scrollNavBy(-220)}
            aria-label="เลื่อนเมนูไปทางซ้าย"
            className="shrink-0 h-full px-1.5 flex items-center justify-center text-indigo-600 hover:bg-indigo-50/80 transition-colors border-r border-indigo-100/70 bg-white/80 cursor-pointer"
          >
            <ChevronLeft size={18} />
          </button>
        )}
        <div
          ref={navScrollRef}
          onScroll={updateNavScrollState}
          onWheel={(e) => {
            const el = navScrollRef.current;
            if (!el || el.scrollWidth <= el.clientWidth) return;
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
              el.scrollLeft += e.deltaY;
            }
          }}
          className="flex-1 h-full overflow-x-auto no-scrollbar flex items-center"
        >
          <div className="flex items-center w-max mx-auto px-2 sm:px-3 gap-0.5 sm:gap-1 lg:gap-1.5">
            {[
              ...NAV_ITEMS,
              ...(isAdminEmail(currentUser?.email) ? [{ id: 'admin', icon: Shield, label: 'หลังบ้าน' }] : [])
            ].map(({ id, icon: Icon, label }) => {
              const active = activeTab === id;
              const lockedNav = isNavTabLocked(id);
              return (
                <button
                  key={id}
                  type="button"
                  data-nav-id={id}
                  onClick={() => setActiveTab(id)}
                  className={`flex flex-col items-center justify-center gap-1 px-1.5 sm:px-2 py-1.5 rounded-xl min-w-[54px] sm:min-w-[58px] lg:min-w-[62px] shrink-0 whitespace-nowrap transition-all duration-200 relative cursor-pointer ${active ? 'nav-tab-active' : ''}`}
                  style={active
                    ? { color: 'var(--c-indigo-mid)' }
                    : { color: 'var(--c-text-subtle)' }
                  }
                >
                  {active && (
                    <motion.div
                      layoutId="nav-pill"
                      className="absolute inset-0 rounded-xl"
                      style={{ background: 'var(--c-indigo-pale)' }}
                      transition={{ type: 'spring', bounce: 0.25, duration: 0.4 }}
                    />
                  )}
                  <div className="relative z-10">
                    <Icon size={20} strokeWidth={active ? 2.5 : 1.8} />
                    {lockedNav ? (
                      <span
                        className="absolute -top-1.5 -right-2 w-4 h-4 rounded-full bg-amber-100 border border-amber-300 text-amber-700 flex items-center justify-center shadow-2xs"
                        title="สำหรับสมาชิก (เริ่มต้น 69฿)"
                      >
                        <Lock size={9} strokeWidth={2.5} />
                      </span>
                    ) : id === 'study_hub' && dueWordbookCount > 0 ? (
                      <span
                        className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-rose-600 text-white text-[9px] font-extrabold flex items-center justify-center tabular-nums shadow-xs"
                        title={`มีคำศัพท์ถึงกำหนดทบทวนวันนี้ ${dueWordbookCount} คำ`}
                      >
                        {dueWordbookCount > 99 ? '99+' : dueWordbookCount}
                      </span>
                    ) : null}
                  </div>
                  <span className="text-[10px] font-bold tracking-tight relative z-10 leading-none">{label}</span>
                </button>
              );
            })}
          </div>
        </div>
        {navCanScrollRight && (
          <button
            type="button"
            onClick={() => scrollNavBy(220)}
            aria-label="เลื่อนเมนูไปทางขวา"
            className="shrink-0 h-full px-1.5 flex items-center justify-center text-indigo-600 hover:bg-indigo-50/80 transition-colors border-l border-indigo-100/70 bg-white/80 cursor-pointer"
          >
            <ChevronRight size={18} />
          </button>
        )}
      </nav>

      {/* Login Modal */}
      <InstallPromptModal 
        isOpen={showInstallPrompt}
        onClose={() => {
          setShowInstallPrompt(false);
          setShowLogin(true);
        }}
        deferredPrompt={deferredPrompt}
      />
      {showLogin && (
        <LoginArea
          onLogin={(user) => { 
            setCurrentUser(user); 
            setShowLogin(false); 
            if (loginPromptState === 'prompting') {
              setLoginPromptState('done');
              speak("ลงชื่อเข้าใช้สำเร็จ ขอให้สนุกกับการเรียนนะครับ");
            }
          }}
          onClose={() => {
            setShowLogin(false);
            if (loginPromptState === 'prompting') {
              setLoginPromptState('done');
              speak("ขอให้สนุกกับการเรียนนะครับ");
            }
          }}
        />
      )}

      {/* Subscription & Credit Modal */}
      <SubscriptionModal
        isOpen={showSubModal}
        initialTab={subModalTab}
        onClose={() => setShowSubModal(false)}
        onSubscriptionUpdated={(s) => setSubState(s)}
      />

      {/* BYOK (Bring Your Own Key) Settings Modal */}
      <ByokModal
        isOpen={showByokModal}
        onClose={() => setShowByokModal(false)}
        subState={subState}
        onKeyUpdated={() => setHasByok(hasActiveByokKey())}
      />

      {/* One-time First-Visit Placement Pre-Test Welcome Card */}
      <PlacementWelcomeModal
        isOpen={showPlacementWelcome}
        activeLang={activeLang === 'CN' ? 'CN' : 'EN'}
        onStartPlacement={(lang) => {
          dismissPlacementWelcome();
          setShowPlacementWelcome(false);
          if (lang === 'EN' || lang === 'CN') {
            setActiveLang(lang);
          }
          setActiveTab('placement');
        }}
        onDismiss={() => {
          dismissPlacementWelcome();
          setShowPlacementWelcome(false);
        }}
      />

      {/* One-time First-Visit Placement Pre-Test Welcome Card */}
      <PlacementWelcomeModal
        isOpen={showPlacementWelcome}
        activeLang={activeLang === 'CN' ? 'CN' : 'EN'}
        onStartPlacement={(lang) => {
          dismissPlacementWelcome();
          setShowPlacementWelcome(false);
          if (lang === 'EN' || lang === 'CN') {
            setActiveLang(lang);
          }
          setActiveTab('placement');
        }}
        onDismiss={() => {
          dismissPlacementWelcome();
          setShowPlacementWelcome(false);
        }}
      />

      {/* Welcome Screen Overlay */}
      <AnimatePresence>
        {!hasStarted && (
          <motion.div
            initial={{ opacity: 1 }}
            exit={{ opacity: 0, scale: 1.05 }}
            className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-white/70 backdrop-blur-xl"
          >
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              className="flex flex-col items-center gap-6 p-8 bg-white rounded-3xl shadow-2xl border border-indigo-50 max-w-sm text-center"
            >
              <div className="w-20 h-20 bg-gradient-to-br from-indigo-500 to-purple-600 rounded-2xl flex items-center justify-center shadow-lg shadow-indigo-500/30">
                <Bot size={40} className="text-white" />
              </div>
              <div>
                <h1 className="text-3xl font-black bg-clip-text text-transparent bg-gradient-to-r from-indigo-600 to-purple-600 tracking-tight">Polyglot AI</h1>
                <p className="text-slate-500 mt-2 font-medium">ผู้ช่วย AI อัจฉริยะสำหรับการเรียนภาษา</p>
              </div>
              <button
                onClick={handleStart}
                className="w-full py-3.5 bg-gradient-to-r from-indigo-600 to-purple-600 text-white font-bold text-lg rounded-2xl shadow-xl hover:shadow-2xl hover:scale-[1.02] transition-all active:scale-95"
              >
                เริ่มเรียนรู้
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Interactive Robot Tutorial Engine */}
      <TutorialOverlay
        steps={activeTutorialScript?.steps || []}
        isActive={isTutorialActive}
        activeTopicKey={activeTutorialKey}
        activeTopicTitle={activeTutorialScript?.shortTitle || activeTutorialScript?.pageTitle}
        availableTopics={activeTutorialTopics}
        onSelectTopic={(key) => {
          if (TUTORIAL_SCRIPTS[key]) {
            setTutorialOverrideKey(key);
          }
        }}
        zIndexClass={tutorialModalLayer ? 'z-[130]' : 'z-[70]'}
        onClose={() => {
          setIsTutorialActive(false);
          if (tutorialOverrideKey === 'guest_onboarding' && !currentUser && loginPromptState === 'pending') {
            setLoginPromptState('prompting');
          }
          setTutorialOverrideKey(null);
          setTutorialModalLayer(false);
          setTutorialCustomTopics(null);
        }}
      />

      {/* Built-in Desktop Screen & Facecam Studio */}
      <PromoStudioRecorder
        openTrigger={recorderOpenTrigger}
        onActiveStateChange={setIsRecorderActive}
      />

      {/* Dedicated iPad / Mobile Video-Only Floating Facecam Mode (Native Screen Recording) */}
      <MobileCameraOverlay
        openTrigger={mobileCamOpenTrigger}
        onActiveStateChange={setIsMobileCamActive}
        onOpenStandaloneSubtitles={() => setShowStandaloneSubtitles(true)}
      />

      {/* Standalone Upload-Any-Video Gemini AI Subtitle Studio (5 Credits) */}
      <StandaloneSubtitleModal
        isOpen={showStandaloneSubtitles}
        onClose={() => setShowStandaloneSubtitles(false)}
      />

      {/* Global Box-to-Translate Overlay (Triggered from Top Header / Alt+T; auto-hidden on exam tabs) */}
      <ScreenSnipTranslator
        activeTab={activeTab}
        activeLang={activeLang}
        hasStarted={hasStarted}
        openTrigger={snipOpenTrigger}
      />

      {/* Legal, PDPA Privacy, Refund Policy & Instant Account Deletion Center */}
      <LegalCenterModal
        onAccountDeleted={() => {
          clearSubscriptionCache();
          clearLocalByokSession();
          setHasByok(false);
          setSubState(null);
          setCurrentUser(null);
        }}
      />
    </div>
  );
}
