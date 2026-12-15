export type GuideDeviceClass = 'desktop' | 'tablet' | 'mobile';

export interface DeviceDetectionResult {
  actualClass: GuideDeviceClass;
  labelTh: string;
  signalsSummary: string;
  supportsDisplayMedia: boolean;
}

export interface VisibleControlSummary {
  id?: string;
  label: string;
  kind: 'button' | 'input' | 'tab' | 'link';
}

export interface GuideCommandHandlers {
  activeTab: string;
  activeLang: 'EN' | 'CN' | 'TH';
  navigateToTab: (tabId: string) => { ok: boolean; message: string };
  switchLanguage: (lang: 'EN' | 'CN') => { ok: boolean; message: string };
  openModal: (modal: string) => { ok: boolean; message: string };
  onActionExecuted?: (summaryTh: string) => void;
}

export interface GuideToolExecutionResult {
  ok: boolean;
  message: string;
  data?: Record<string, any>;
}

const VALID_USER_TABS: Record<string, string> = {
  call: 'วิดีโอคอล',
  lessons: 'คลังคำศัพท์',
  flashcards: 'แฟลชการ์ด',
  vocab: 'คัดศัพท์',
  vocab_exam: 'สอบศัพท์',
  vocab_games: 'เกมคำศัพท์',
  translate: 'แปลภาษา',
  exercises: 'บทเรียน',
  exams: 'ข้อสอบ',
  mocktests: 'จำลองสอบ',
  karaoke: 'คาราโอเกะ',
  reading: 'อ่านเรื่องสั้น',
  study_hub: 'สมุดเรียน',
  community: 'ชุมชน',
  contact: 'ติดต่อ',
};

export function getTabLabelTh(tabId: string): string {
  return VALID_USER_TABS[tabId] || tabId;
}

export function detectActualDeviceClass(): DeviceDetectionResult {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      actualClass: 'desktop',
      labelTh: 'คอมพิวเตอร์ (Desktop / Laptop)',
      signalsSummary: 'Desktop environment',
      supportsDisplayMedia: false,
    };
  }

  const ua = navigator.userAgent || '';
  const platform = navigator.platform || '';
  const maxTouchPoints = navigator.maxTouchPoints || 0;
  const uaDataMobile = Boolean((navigator as any).userAgentData?.mobile);
  const finePointer = window.matchMedia ? window.matchMedia('(pointer: fine)').matches : false;
  const coarsePointer = window.matchMedia ? window.matchMedia('(pointer: coarse)').matches : false;
  const hoverCapable = window.matchMedia ? window.matchMedia('(hover: hover)').matches : false;
  const minScreen = Math.min(window.screen?.width || window.innerWidth, window.screen?.height || window.innerHeight);
  const maxScreen = Math.max(window.screen?.width || window.innerWidth, window.screen?.height || window.innerHeight);
  const supportsDisplayMedia = Boolean(
    navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function'
  );

  const isIPhoneOrPod = /iPhone|iPod/i.test(ua);
  const isIPad = /iPad/i.test(ua) || (platform === 'MacIntel' && maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);
  const isAndroidPhone = isAndroid && /Mobile/i.test(ua);
  const isAndroidTablet = isAndroid && !/Mobile/i.test(ua);
  const isWindowsOrMacDesktop = /Windows NT|Macintosh|Linux x86_64|CrOS/i.test(ua) && !isIPad && !isAndroid;

  let actualClass: GuideDeviceClass = 'desktop';

  if (isIPhoneOrPod || isAndroidPhone || uaDataMobile) {
    actualClass = 'mobile';
  } else if (isIPad || isAndroidTablet || (/Tablet|Silk|PlayBook/i.test(ua))) {
    actualClass = 'tablet';
  } else if (isWindowsOrMacDesktop && (finePointer || hoverCapable || supportsDisplayMedia)) {
    actualClass = 'desktop';
  } else if (coarsePointer && !finePointer) {
    actualClass = minScreen >= 600 && maxScreen >= 820 ? 'tablet' : 'mobile';
  } else if (minScreen < 540) {
    actualClass = 'mobile';
  } else {
    actualClass = 'desktop';
  }

  const labelTh =
    actualClass === 'desktop'
      ? 'คอมพิวเตอร์ (Desktop / Laptop)'
      : actualClass === 'tablet'
      ? 'ไอแพด / แท็บเล็ต (Tablet)'
      : 'โทรศัพท์มือถือ (Mobile)';

  const signalsSummary = `${Math.round(window.innerWidth)}×${Math.round(window.innerHeight)} · ${
    finePointer ? 'เมาส์/แทร็กแพด' : 'หน้าจอสัมผัส'
  }${supportsDisplayMedia ? ' · รองรับแชร์หน้าจอ' : ''}`;

  return {
    actualClass,
    labelTh,
    signalsSummary,
    supportsDisplayMedia,
  };
}

export function isDeviceModeAllowed(actual: GuideDeviceClass, selected: GuideDeviceClass): boolean {
  if (actual === selected) return true;
  // Authorized downgrade exception: real Computer users may downgrade to Tablet or Mobile mode.
  if (actual === 'desktop' && (selected === 'tablet' || selected === 'mobile')) {
    return true;
  }
  return false;
}

function isElementVisible(el: HTMLElement): boolean {
  if (!el || !el.isConnected) return false;
  if (el.closest('[data-ai-guide-ui="true"]')) return false;
  if (el.closest('[data-admin-only="true"]')) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width >= 6 && rect.height >= 6;
}

function extractElementLabel(el: HTMLElement): string {
  const aiLabel = el.getAttribute('data-ai-label');
  if (aiLabel?.trim()) return aiLabel.trim();

  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel?.trim()) return ariaLabel.trim();

  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    if (el.placeholder?.trim()) return el.placeholder.trim();
    if (el.id) {
      const labelEl = document.querySelector<HTMLLabelElement>(`label[for="${CSS.escape(el.id)}"]`);
      if (labelEl?.innerText?.trim()) return labelEl.innerText.trim();
    }
    if (el.name?.trim()) return el.name.trim();
  }

  const title = el.getAttribute('title');
  const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  if (text && text.length <= 64) return text;
  if (title?.trim()) return title.trim().slice(0, 64);
  if (text) return text.slice(0, 64);
  return '';
}

export function scanVisibleControls(): VisibleControlSummary[] {
  if (typeof document === 'undefined') return [];
  const nodes = document.querySelectorAll<HTMLElement>(
    'main button, main input, main textarea, main [role="button"], main [role="tab"], [role="dialog"] button, [role="dialog"] input, [role="dialog"] textarea, header button, nav button, [data-ai-action]'
  );

  const results: VisibleControlSummary[] = [];
  const seen = new Set<string>();

  for (const el of Array.from(nodes)) {
    if (results.length >= 40) break;
    if (!isElementVisible(el)) continue;
    if ((el as HTMLButtonElement).disabled) continue;

    const label = extractElementLabel(el);
    if (!label) continue;

    // Never expose admin navigation buttons to user AI guide
    if (
      el.getAttribute('data-nav-id') === 'admin' ||
      /admin|หลังบ้าน|ศูนย์ควบคุมระบบ/i.test(label)
    ) {
      continue;
    }

    const kind: VisibleControlSummary['kind'] =
      el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
        ? 'input'
        : el.getAttribute('role') === 'tab' || el.hasAttribute('data-nav-id')
        ? 'tab'
        : el.tagName === 'A'
        ? 'link'
        : 'button';

    const dedupeKey = `${kind}:${label.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const actionId = el.getAttribute('data-ai-action') || el.id || undefined;
    results.push({
      ...(actionId ? { id: actionId.slice(0, 60) } : {}),
      label: label.slice(0, 60),
      kind,
    });
  }

  return results;
}

export function triggerElementSpotlight(el: HTMLElement, caption?: string): void {
  if (typeof document === 'undefined' || !el) return;
  try {
    el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
  } catch {}

  const showRing = () => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const existing = document.getElementById('polyglot-ai-guide-spotlight');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'polyglot-ai-guide-spotlight';
    overlay.setAttribute('data-ai-guide-ui', 'true');
    overlay.style.position = 'fixed';
    overlay.style.left = `${Math.max(4, rect.left - 6)}px`;
    overlay.style.top = `${Math.max(4, rect.top - 6)}px`;
    overlay.style.width = `${rect.width + 12}px`;
    overlay.style.height = `${rect.height + 12}px`;
    overlay.style.borderRadius = '14px';
    overlay.style.border = '2.5px solid #4f46e5';
    overlay.style.boxShadow = '0 0 0 6px rgba(79, 70, 229, 0.22), 0 10px 25px rgba(79, 70, 229, 0.28)';
    overlay.style.pointerEvents = 'none';
    overlay.style.zIndex = '9999';
    overlay.style.transition = 'opacity 250ms ease';

    if (caption) {
      const tag = document.createElement('div');
      tag.textContent = caption;
      tag.style.position = 'absolute';
      tag.style.top = '-28px';
      tag.style.left = '0';
      tag.style.background = '#4f46e5';
      tag.style.color = '#ffffff';
      tag.style.fontSize = '11px';
      tag.style.fontWeight = '700';
      tag.style.padding = '3px 9px';
      tag.style.borderRadius = '8px';
      tag.style.whiteSpace = 'nowrap';
      tag.style.boxShadow = '0 4px 12px rgba(15, 23, 42, 0.18)';
      overlay.appendChild(tag);
    }

    document.body.appendChild(overlay);
    window.setTimeout(() => {
      overlay.style.opacity = '0';
      window.setTimeout(() => overlay.remove(), 260);
    }, 2000);
  };

  window.setTimeout(showRing, 180);
}

function normalizeMatchText(s: string): string {
  return s.toLowerCase().replace(/[\s\-_.,!?()[\]'"/]+/g, ' ').trim();
}

function findMatchingControl(label: string, actionId?: string): HTMLElement | null {
  if (actionId) {
    const byAction =
      document.querySelector<HTMLElement>(`[data-ai-action="${CSS.escape(actionId)}"]`) ||
      document.getElementById(actionId);
    if (byAction && isElementVisible(byAction) && !byAction.closest('[data-admin-only="true"]')) {
      return byAction;
    }
  }

  const target = normalizeMatchText(label);
  if (!target) return null;

  const candidates = Array.from(
    document.querySelectorAll<HTMLElement>(
      'main button, main [role="button"], main [role="tab"], [role="dialog"] button, header button, nav button, [data-ai-action]'
    )
  ).filter((el) => {
    if (!isElementVisible(el)) return false;
    if ((el as HTMLButtonElement).disabled) return false;
    if (el.getAttribute('data-nav-id') === 'admin') return false;
    return true;
  });

  let bestEl: HTMLElement | null = null;
  let bestScore = 0;

  for (const el of candidates) {
    const text = normalizeMatchText(extractElementLabel(el));
    if (!text) continue;
    if (/admin|หลังบ้าน|ศูนย์ควบคุมระบบ/i.test(text)) continue;

    let score = 0;
    if (text === target) score = 100;
    else if (text.includes(target)) score = 75;
    else if (target.includes(text) && text.length >= 2) score = 60;
    else {
      const targetTokens = target.split(' ').filter((w) => w.length >= 2);
      const matches = targetTokens.filter((tok) => text.includes(tok)).length;
      if (targetTokens.length > 0 && matches > 0) {
        score = Math.round((matches / targetTokens.length) * 55);
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestEl = el;
    }
  }

  return bestScore >= 40 ? bestEl : null;
}

function findMatchingInput(targetHint: string): HTMLInputElement | HTMLTextAreaElement | null {
  const inputs = Array.from(
    document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      'main input:not([type="hidden"]):not([type="file"]):not([type="checkbox"]):not([type="radio"]), main textarea, [role="dialog"] input:not([type="hidden"]):not([type="file"]), [role="dialog"] textarea'
    )
  ).filter((el) => isElementVisible(el) && !el.disabled && !el.readOnly);

  if (inputs.length === 0) return null;
  if (inputs.length === 1) return inputs[0];

  const hint = normalizeMatchText(targetHint);
  let best: HTMLInputElement | HTMLTextAreaElement | null = null;
  let bestScore = -1;

  for (const el of inputs) {
    const label = normalizeMatchText(extractElementLabel(el));
    let score = 0;
    if (hint && label === hint) score = 100;
    else if (hint && label.includes(hint)) score = 75;
    else if (hint && hint.includes(label) && label.length >= 2) score = 60;
    else if (el.tagName === 'TEXTAREA' && /แปล|พิมพ์|ข้อความ|บทความ|คำตอบ|translate|text/i.test(hint)) score = 50;
    else if (el.type === 'search' && /ค้นหา|search|เพลง/i.test(hint)) score = 50;

    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  }

  return best || inputs[0];
}

function setReactInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype =
    el instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
  if (descriptor && descriptor.set) {
    descriptor.set.call(el, value);
  } else {
    el.value = value;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

export function executeGuideToolAction(
  name: string,
  args: Record<string, any>,
  handlers: GuideCommandHandlers
): GuideToolExecutionResult {
  const notify = (text: string) => {
    handlers.onActionExecuted?.(text);
  };

  if (name === 'navigate_to_tab') {
    const tabId = String(args?.tabId || '').trim();
    if (!VALID_USER_TABS[tabId]) {
      return {
        ok: false,
        message: `ไม่พบหน้า "${tabId}" ในแอป หรือหน้านี้ไม่รองรับการสั่งเปิดผ่านผู้ช่วย`,
      };
    }
    const res = handlers.navigateToTab(tabId);
    if (res.ok) {
      notify(`เปิดหน้า ${getTabLabelTh(tabId)}`);
    }
    return res;
  }

  if (name === 'switch_language') {
    const langRaw = String(args?.lang || '').toUpperCase().trim();
    const lang = langRaw === 'CN' || langRaw === 'ZH' ? 'CN' : 'EN';
    const res = handlers.switchLanguage(lang);
    if (res.ok) {
      notify(`สลับภาษาเรียนเป็น ${lang === 'CN' ? 'ภาษาจีน (CN)' : 'ภาษาอังกฤษ (EN)'}`);
    }
    return res;
  }

  if (name === 'open_app_modal') {
    const modal = String(args?.modal || '').trim();
    const res = handlers.openModal(modal);
    if (res.ok) {
      notify(res.message);
    }
    return res;
  }

  if (name === 'scroll_page') {
    const dir = String(args?.direction || 'down').toLowerCase();
    const mainEl = document.querySelector<HTMLElement>('main');
    const scroller = mainEl && mainEl.scrollHeight > mainEl.clientHeight + 20 ? mainEl : null;
    if (dir === 'top') {
      scroller ? scroller.scrollTo({ top: 0, behavior: 'smooth' }) : window.scrollTo({ top: 0, behavior: 'smooth' });
      notify('เลื่อนขึ้นบนสุดของหน้า');
    } else if (dir === 'bottom') {
      scroller
        ? scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' })
        : window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
      notify('เลื่อนลงล่างสุดของหน้า');
    } else {
      const delta = dir === 'up' ? -420 : 420;
      scroller ? scroller.scrollBy({ top: delta, behavior: 'smooth' }) : window.scrollBy({ top: delta, behavior: 'smooth' });
      notify(dir === 'up' ? 'เลื่อนหน้าขึ้น' : 'เลื่อนหน้าลง');
    }
    return { ok: true, message: `เลื่อนหน้าไปทิศทาง ${dir} เรียบร้อยแล้ว` };
  }

  if (name === 'inspect_current_screen') {
    const controls = scanVisibleControls();
    const headings = Array.from(document.querySelectorAll<HTMLElement>('main h1, main h2, main h3'))
      .filter(isElementVisible)
      .slice(0, 6)
      .map((h) => (h.innerText || '').trim())
      .filter(Boolean);

    return {
      ok: true,
      message: `กำลังอยู่ที่หน้า ${getTabLabelTh(handlers.activeTab)} (ภาษา ${handlers.activeLang}) พบปุ่ม/ช่องกรอก ${controls.length} รายการ`,
      data: {
        activeTab: handlers.activeTab,
        activeTabLabel: getTabLabelTh(handlers.activeTab),
        activeLang: handlers.activeLang,
        headings,
        visibleControls: controls.slice(0, 28),
      },
    };
  }

  if (name === 'click_visible_control') {
    const label = String(args?.label || '').trim();
    const actionId = typeof args?.actionId === 'string' ? args.actionId.trim() : undefined;
    const targetEl = findMatchingControl(label, actionId);
    if (!targetEl) {
      return {
        ok: false,
        message: `ไม่พบปุ่ม "${label}" บนหน้าจอปัจจุบัน ลองตรวจสอบหน้าจอก่อนหรือบอกชื่อปุ่มให้ชัดขึ้น`,
        data: { visibleControls: scanVisibleControls().slice(0, 20) },
      };
    }

    const matchedLabel = extractElementLabel(targetEl) || label;
    triggerElementSpotlight(targetEl, `AI กด: ${matchedLabel.slice(0, 24)}`);
    targetEl.click();
    notify(`กดปุ่ม "${matchedLabel.slice(0, 32)}"`);
    return {
      ok: true,
      message: `กดปุ่ม "${matchedLabel}" เรียบร้อยแล้ว`,
    };
  }

  if (name === 'fill_visible_input') {
    const targetHint = String(args?.targetHint || '').trim();
    const value = String(args?.value || '');
    const submit = Boolean(args?.submit);
    const inputEl = findMatchingInput(targetHint);
    if (!inputEl) {
      return {
        ok: false,
        message: `ไม่พบช่องกรอกข้อความที่ตรงกับ "${targetHint}" บนหน้าจอนี้`,
      };
    }

    inputEl.focus();
    setReactInputValue(inputEl, value);
    triggerElementSpotlight(inputEl, `AI พิมพ์ข้อความแล้ว`);

    if (submit) {
      const form = inputEl.closest('form');
      if (form) {
        const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"], button:not([type])');
        if (submitBtn && !submitBtn.disabled) {
          submitBtn.click();
        } else {
          form.requestSubmit?.();
        }
      } else {
        inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
        inputEl.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
      }
    }

    notify(`กรอกข้อความ "${value.slice(0, 24)}"`);
    return {
      ok: true,
      message: `กรอกข้อความ "${value}" ลงในช่องที่ต้องการเรียบร้อยแล้ว${submit ? ' และส่งคำสั่งแล้ว' : ''}`,
    };
  }

  return { ok: false, message: `ไม่รู้จักคำสั่ง ${name}` };
}

/**
 * Lightweight, CORS-safe Tablet DOM Snapshot rendered onto an offscreen Canvas
 * so Gemini Live can visually inspect the active screen layout without getDisplayMedia.
 */
export function captureTabletDomSnapshotBase64(activeTab: string, activeLang: string): string | null {
  if (typeof document === 'undefined') return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 768;
    canvas.height = 512;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Header bar
    ctx.fillStyle = '#312e81';
    ctx.fillRect(0, 0, canvas.width, 54);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 20px sans-serif';
    ctx.fillText(`Polyglot AI · ${getTabLabelTh(activeTab)} (${activeLang})`, 20, 34);

    // Visible headings
    const headings = Array.from(document.querySelectorAll<HTMLElement>('main h1, main h2, main h3'))
      .filter(isElementVisible)
      .slice(0, 5)
      .map((h) => (h.innerText || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    let y = 86;
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 17px sans-serif';
    ctx.fillText('หัวข้อที่แสดงอยู่บนหน้าจอ:', 20, y);
    y += 26;

    ctx.font = '15px sans-serif';
    ctx.fillStyle = '#334155';
    for (const h of headings.length ? headings : ['กำลังแสดงหน้า ' + getTabLabelTh(activeTab)]) {
      ctx.fillText(`• ${h.slice(0, 70)}`, 26, y);
      y += 22;
    }

    // Visible controls grid
    y += 14;
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 17px sans-serif';
    ctx.fillText('ปุ่มและช่องกรอกที่ใช้งานได้ตอนนี้:', 20, y);
    y += 26;

    const controls = scanVisibleControls().slice(0, 18);
    ctx.font = '14px sans-serif';
    let col = 0;
    for (const c of controls) {
      const x = col === 0 ? 24 : 395;
      ctx.fillStyle = c.kind === 'input' ? '#eff6ff' : '#ffffff';
      ctx.strokeStyle = c.kind === 'input' ? '#93c5fd' : '#cbd5e1';
      ctx.lineWidth = 1;
      ctx.fillRect(x, y - 16, 350, 24);
      ctx.strokeRect(x, y - 16, 350, 24);
      ctx.fillStyle = '#1e293b';
      const prefix = c.kind === 'input' ? '[ช่องกรอก] ' : c.kind === 'tab' ? '[แท็บ] ' : '[ปุ่ม] ';
      ctx.fillText(`${prefix}${c.label}`.slice(0, 38), x + 8, y);

      if (col === 0) {
        col = 1;
      } else {
        col = 0;
        y += 30;
        if (y > 492) break;
      }
    }

    const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
    return dataUrl.split(',')[1] || null;
  } catch {
    return null;
  }
}
