import React from 'react';
import { Info } from 'lucide-react';

interface YouTubeSnipNoticeProps {
  /** Use 'dark' when rendered inside dark-surface cinema/karaoke video containers */
  variant?: 'light' | 'dark';
  className?: string;
}

/**
 * Concise, clearly visible notice placed right beside/under YouTube embeds across the app
 * explaining that browser security blocks Box-to-Translate pixel capture inside YouTube iframes,
 * while subtitles, lyrics, and text outside the video frame work normally.
 */
export const YouTubeSnipNotice: React.FC<YouTubeSnipNoticeProps> = ({
  variant = 'light',
  className = '',
}) => {
  const toneClasses =
    variant === 'dark'
      ? 'bg-slate-900/90 border-slate-700/80 text-slate-300'
      : 'bg-amber-50/75 border-amber-200/80 text-amber-900';

  const iconClasses = variant === 'dark' ? 'text-sky-400' : 'text-amber-600';

  return (
    <div
      data-snip-ui="true"
      className={`flex items-start gap-2 rounded-xl border px-3 py-1.5 text-[11px] leading-snug ${toneClasses} ${className}`}
    >
      <Info size={13} className={`${iconClasses} shrink-0 mt-0.5`} />
      <span>
        หมายเหตุ: เครื่องมือ <strong>วาดกรอบแปล</strong> ไม่สามารถจับข้อความที่ฝังในกรอบวิดีโอ YouTube โดยตรงได้
        — สามารถวาดกรอบแปลที่ซับไตเติล บทพูด หรือเนื้อเพลงด้านนอกกรอบวิดีโอได้ตามปกติครับ
      </span>
    </div>
  );
};

export default YouTubeSnipNotice;
