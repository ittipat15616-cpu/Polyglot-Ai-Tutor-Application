import {
  CrossSetConfidenceSummary,
  PLACEMENT_SKILL_META,
  PlacementAnswerMap,
  PlacementAttemptRecord,
  PlacementEvaluation,
  PlacementLang,
  PlacementProgressPoint,
  PlacementProgressSummary,
  PlacementQuestion,
  PlacementSkillCategory,
  SkillScoreSummary,
  TierScoreSummary,
  getLevelCodeByTier,
} from '../types/placement';

const TIER_WEIGHTS: Record<1 | 2 | 3 | 4 | 5 | 6, number> = {
  1: 1.0,
  2: 1.3,
  3: 1.7,
  4: 2.1,
  5: 2.6,
  6: 3.1,
};

const SKILL_ORDER: PlacementSkillCategory[] = [
  'context_vocab',
  'grammar',
  'dialogue',
  'reading',
  'cohesion',
  'idiom_nuance',
];

function clampTier(n: number): 1 | 2 | 3 | 4 | 5 | 6 {
  if (n <= 1) return 1;
  if (n >= 6) return 6;
  return Math.round(n) as 1 | 2 | 3 | 4 | 5 | 6;
}

/**
 * Evaluates a 30-question progressive placement test using an institutional
 * Mastery-Floor + Anti-Guessing algorithm.
 *
 * - Skipping ("ไม่แน่ใจ / ข้ามข้อนี้") scores 0 with zero guessing penalty.
 * - Mastery Floor measures contiguous competency from Tier 1 upward (>=3/5 per tier),
 *   allowing at most 1 minor slip (2/5) if the immediately following tier is strongly passed (>=4/5).
 * - Guessing Anomaly detects erratic patterns where lower foundations are not passed
 *   yet upper tiers have random lucky hits or high wrong rates without skipping.
 */
export function evaluatePlacementAttempt(
  lang: PlacementLang,
  questions: PlacementQuestion[],
  answersMap: PlacementAnswerMap
): PlacementEvaluation {
  const tierBuckets: Record<1 | 2 | 3 | 4 | 5 | 6, { correct: number; wrong: number; skipped: number; total: number }> = {
    1: { correct: 0, wrong: 0, skipped: 0, total: 0 },
    2: { correct: 0, wrong: 0, skipped: 0, total: 0 },
    3: { correct: 0, wrong: 0, skipped: 0, total: 0 },
    4: { correct: 0, wrong: 0, skipped: 0, total: 0 },
    5: { correct: 0, wrong: 0, skipped: 0, total: 0 },
    6: { correct: 0, wrong: 0, skipped: 0, total: 0 },
  };

  const skillBuckets: Record<
    PlacementSkillCategory,
    { correct: number; wrong: number; skipped: number; total: number }
  > = {
    context_vocab: { correct: 0, wrong: 0, skipped: 0, total: 0 },
    grammar: { correct: 0, wrong: 0, skipped: 0, total: 0 },
    dialogue: { correct: 0, wrong: 0, skipped: 0, total: 0 },
    reading: { correct: 0, wrong: 0, skipped: 0, total: 0 },
    cohesion: { correct: 0, wrong: 0, skipped: 0, total: 0 },
    idiom_nuance: { correct: 0, wrong: 0, skipped: 0, total: 0 },
  };

  let rawCorrect = 0;
  let rawWrong = 0;
  let rawSkipped = 0;
  let weightedEarned = 0;
  let weightedMax = 0;

  for (const q of questions) {
    const t = tierBuckets[q.tierIndex];
    const s = skillBuckets[q.skill];
    const w = TIER_WEIGHTS[q.tierIndex];
    t.total += 1;
    s.total += 1;
    weightedMax += w;

    const ans = answersMap[q.id];
    if (ans === undefined || ans === 'skipped') {
      rawSkipped += 1;
      t.skipped += 1;
      s.skipped += 1;
    } else if (ans === q.correctIndex) {
      rawCorrect += 1;
      t.correct += 1;
      s.correct += 1;
      weightedEarned += w;
    } else {
      rawWrong += 1;
      t.wrong += 1;
      s.wrong += 1;
    }
  }

  const tierScores: TierScoreSummary[] = ([1, 2, 3, 4, 5, 6] as const).map((tierIndex) => {
    const b = tierBuckets[tierIndex];
    const passThreshold = b.total >= 5 ? 3 : Math.ceil(b.total * 0.6);
    return {
      tierIndex,
      levelCode: getLevelCodeByTier(lang, tierIndex),
      correct: b.correct,
      wrong: b.wrong,
      skipped: b.skipped,
      total: b.total,
      passed: b.total > 0 && b.correct >= passThreshold,
    };
  });

  // Compute Mastery Floor: contiguous tiers passed from Tier 1 upward.
  // Allows at most 1 minor slip (2/5) if the very next tier is strongly passed (>=4/5).
  let masteryFloorTier = 0;
  let slipUsed = false;
  for (let i = 0; i < tierScores.length; i++) {
    const current = tierScores[i];
    const next = tierScores[i + 1];
    if (current.passed) {
      masteryFloorTier = current.tierIndex;
    } else if (!slipUsed && current.correct >= 2 && next && next.correct >= 4) {
      slipUsed = true;
      masteryFloorTier = current.tierIndex;
    } else {
      break;
    }
  }

  // Detect Guessing Anomaly:
  // Case A: Failed foundational Tier 1 or Tier 2 (<3/5 on either), yet answered wrong on many upper tiers
  // or scored lucky hits on Tier 5-6 (>=2 correct in T5+T6 while T1+T2 <= 4/10).
  const lowCorrect = tierScores[0].correct + tierScores[1].correct;
  const highCorrect = tierScores[4].correct + tierScores[5].correct;
  const highWrong = tierScores[4].wrong + tierScores[5].wrong;
  const midHighWrong =
    tierScores[2].wrong + tierScores[3].wrong + tierScores[4].wrong + tierScores[5].wrong;

  let guessingFlag = false;
  let guessingNoteTh: string | null = null;

  if (lowCorrect <= 4 && highCorrect >= 3) {
    guessingFlag = true;
    guessingNoteTh =
      'ผลคำตอบช่วงพื้นฐานยังไม่นิ่งแต่มีข้อถูกในระดับสูงปะปน ระบบจึงอิงระดับจากฐานความเข้าใจที่มั่นคงเป็นหลัก แนะนำให้กดปุ่ม "ไม่แน่ใจ / ข้าม" ในข้อที่ไม่รู้จริงเมื่อลองทำชุดถัดไป';
  } else if (masteryFloorTier <= 2 && midHighWrong >= 11 && rawSkipped <= 2) {
    guessingFlag = true;
    guessingNoteTh =
      'พบการเลือกคำตอบในระดับที่เกินฐานความรู้หลายข้อ ระบบจึงประเมินระดับเริ่มต้นจากฐานที่ตอบได้แม่นยำจริงเพื่อป้องกันไม่ให้เนื้อหายากเกินไป';
  } else if (masteryFloorTier <= 3 && highWrong >= 7 && rawSkipped === 0) {
    guessingFlag = true;
    guessingNoteTh =
      'ข้อสอบช่วงระดับสูงมีคำตอบที่คลาดเคลื่อนหลายข้อ ระบบจึงยึดระดับตามฐานความรู้ที่สม่ำเสมอของคุณ';
  }

  // Recommended Study Starting Level:
  // If user has completely mastered Tier k (4-5/5) AND scored at least 2/5 on Tier k+1,
  // they are ready to study at Tier k+1; otherwise start at their Mastery Floor (min Tier 1).
  let recommendedTierNum: number;
  if (masteryFloorTier === 0) {
    recommendedTierNum = 1;
  } else if (masteryFloorTier === 6) {
    recommendedTierNum = 6;
  } else {
    const floorSummary = tierScores[masteryFloorTier - 1];
    const nextSummary = tierScores[masteryFloorTier];
    const floorVeryStrong = floorSummary.correct >= 4;
    const nextHasTraction = nextSummary && nextSummary.correct >= 2;
    if (!guessingFlag && floorVeryStrong && nextHasTraction) {
      recommendedTierNum = masteryFloorTier + 1;
    } else {
      recommendedTierNum = masteryFloorTier;
    }
  }

  // Safety ceiling if strong guessing anomaly occurred
  if (guessingFlag) {
    recommendedTierNum = Math.min(recommendedTierNum, Math.max(1, masteryFloorTier));
  }

  const finalTierIndex = clampTier(recommendedTierNum);
  const weightedScore = weightedMax > 0 ? Math.round((weightedEarned / weightedMax) * 100) : 0;

  const skillScores: SkillScoreSummary[] = SKILL_ORDER.map((skill) => {
    const b = skillBuckets[skill];
    const meta = PLACEMENT_SKILL_META[skill];
    const accuracyPct = b.total > 0 ? Math.round((b.correct / b.total) * 100) : 0;
    return {
      skill,
      labelTh: meta.labelTh,
      shortLabelTh: meta.shortLabelTh,
      correct: b.correct,
      wrong: b.wrong,
      skipped: b.skipped,
      total: b.total,
      accuracyPct,
    };
  });

  const populatedSkills = skillScores.filter((s) => s.total > 0);
  let strongestSkill: PlacementSkillCategory | null = null;
  let weakestSkill: PlacementSkillCategory | null = null;
  if (populatedSkills.length > 0 && rawCorrect > 0) {
    const sorted = [...populatedSkills].sort((a, b) => b.accuracyPct - a.accuracyPct);
    strongestSkill = sorted[0].skill;
    weakestSkill = sorted[sorted.length - 1].skill;
  }

  return {
    recommendedLevel: getLevelCodeByTier(lang, finalTierIndex),
    tierIndex: finalTierIndex,
    masteryFloorTier,
    weightedScore,
    rawCorrect,
    rawWrong,
    rawSkipped,
    totalQuestions: questions.length,
    tierScores,
    skillScores,
    guessingFlag,
    guessingNoteTh,
    strongestSkill,
    weakestSkill,
  };
}

/**
 * Compares results across completed sets (up to 100 per language) to compute
 * current verified level using a Recent Window of the latest 5 completed sets
 * (so longitudinal improvement is never dragged down by old beginner attempts),
 * and recommends the next untaken QA-verified set.
 */
export function computeCrossSetConfidence(
  lang: PlacementLang,
  attempts: PlacementAttemptRecord[],
  availableSetNumbers: number[] = [1, 2, 3, 4, 5]
): CrossSetConfidenceSummary {
  const langAttempts = attempts
    .filter((a) => a.lang === lang)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const latestPerSet: Record<number, PlacementAttemptRecord> = {};
  const recentOrderSetNumbers: number[] = [];
  for (const attempt of langAttempts) {
    if (!latestPerSet[attempt.setNumber]) {
      latestPerSet[attempt.setNumber] = attempt;
      recentOrderSetNumbers.push(attempt.setNumber);
    }
  }

  const completedSetNumbers = Object.keys(latestPerSet)
    .map(Number)
    .sort((a, b) => a - b);

  // Recent window: latest 5 distinct sets tested (ordered most-recent first)
  const recentSetNumbers = recentOrderSetNumbers.slice(0, 5);

  const sortedAvailable = [...availableSetNumbers].sort((a, b) => a - b);
  const nextRecommendedSet =
    sortedAvailable.find((num) => !latestPerSet[num]) ?? null;

  if (completedSetNumbers.length === 0) {
    return {
      lang,
      status: 'none',
      completedSetNumbers: [],
      recentSetNumbers: [],
      latestPerSet,
      verifiedLevel: null,
      verifiedTierIndex: null,
      tierSpread: 0,
      summaryTitleTh: 'ยังไม่ได้ทำแบบทดสอบวัดระดับ',
      summaryDetailTh:
        'เลือกทำชุดที่ 1 เพื่อประเมินระดับตั้งต้น หรือกลับมาสอบชุดใหม่เป็นระยะเพื่อติดตามพัฒนาการของคุณ',
      nextRecommendedSet: sortedAvailable[0] ?? 1,
    };
  }

  if (completedSetNumbers.length === 1) {
    const only = latestPerSet[completedSetNumbers[0]];
    return {
      lang,
      status: 'preliminary',
      completedSetNumbers,
      recentSetNumbers,
      latestPerSet,
      verifiedLevel: only.recommendedLevel,
      verifiedTierIndex: only.tierIndex,
      tierSpread: 0,
      summaryTitleTh: `ผลประเมินเบื้องต้น: ${only.recommendedLevel}`,
      summaryDetailTh:
        'ทำครบ 1 ชุดแล้ว ลองทำเพิ่มอีก 1 ชุดเพื่อยืนยันระดับให้แม่นยำ หรือกลับมาสอบซ้ำหลังฝึกเรียนเพื่อดูกราฟพัฒนาการ',
      nextRecommendedSet,
    };
  }

  // Evaluate consistency across the Recent Window (latest up to 5 sets)
  const windowTiers = recentSetNumbers
    .map((n) => latestPerSet[n].tierIndex)
    .sort((a, b) => a - b);
  const minTier = windowTiers[0];
  const maxTier = windowTiers[windowTiers.length - 1];
  const tierSpread = maxTier - minTier;

  // Lower-conservative median when even number of sets so users don't get placed too hard
  const midIdx = Math.floor((windowTiers.length - 1) / 2);
  const medianTier = clampTier(windowTiers[midIdx]);
  const verifiedLevel = getLevelCodeByTier(lang, medianTier);

  const windowLabel =
    completedSetNumbers.length > 5
      ? `${recentSetNumbers.length} ชุดล่าสุด`
      : `ทั้ง ${recentSetNumbers.length} ชุด`;

  if (tierSpread <= 1) {
    return {
      lang,
      status: 'verified',
      completedSetNumbers,
      recentSetNumbers,
      latestPerSet,
      verifiedLevel,
      verifiedTierIndex: medianTier,
      tierSpread,
      summaryTitleTh: `ยืนยันระดับปัจจุบัน: ${verifiedLevel}`,
      summaryDetailTh:
        tierSpread === 0
          ? `ผลสอบ${windowLabel}ตรงกันที่ระดับ ${verifiedLevel} สะท้อนระดับปัจจุบันของคุณได้อย่างแม่นยำ`
          : `ผลสอบ${windowLabel}ใกล้เคียงกันมาก (ต่างกันเพียง 1 ระดับ) ระดับที่เหมาะกับคุณในตอนนี้คือ ${verifiedLevel}`,
      nextRecommendedSet,
    };
  }

  return {
    lang,
    status: 'inconsistent',
    completedSetNumbers,
    recentSetNumbers,
    latestPerSet,
    verifiedLevel,
    verifiedTierIndex: medianTier,
    tierSpread,
    summaryTitleTh: `ระดับล่าสุดยังไม่นิ่ง (แนะนำช่วง ${verifiedLevel})`,
    summaryDetailTh: `คะแนนใน${windowLabel}มีความต่างกันตั้งแต่ 2 ระดับขึ้นไป อาจสะท้อนการพัฒนาที่กำลังเปลี่ยนผ่าน หรือแนะนำให้กดข้ามในข้อที่ไม่แน่ใจเมื่อทำชุดถัดไป`,
    nextRecommendedSet,
  };
}

/**
 * Builds chronological progress timeline points & growth deltas for a language.
 */
export function buildPlacementProgressSummary(
  lang: PlacementLang,
  attempts: PlacementAttemptRecord[]
): PlacementProgressSummary {
  const chronological = attempts
    .filter((a) => a.lang === lang)
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

  const points: PlacementProgressPoint[] = chronological.map((attempt, idx) => {
    const d = new Date(attempt.createdAt);
    const dateLabel = d.toLocaleDateString('th-TH', {
      day: 'numeric',
      month: 'short',
    });
    const fullDateLabel = d.toLocaleDateString('th-TH', {
      day: 'numeric',
      month: 'short',
      year: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    return {
      attemptId: attempt.id,
      index: idx + 1,
      setNumber: attempt.setNumber,
      dateLabel,
      fullDateLabel,
      tierIndex: attempt.tierIndex,
      levelCode: attempt.recommendedLevel,
      weightedScore: attempt.weightedScore,
      rawCorrect: attempt.rawCorrect,
      rawSkipped: attempt.rawSkipped,
      elapsedSec: attempt.elapsedSec,
      attempt,
    };
  });

  if (points.length === 0) {
    return {
      points: [],
      totalAttempts: 0,
      firstPoint: null,
      latestPoint: null,
      tierDelta: 0,
      scoreDelta: 0,
      highestTierIndex: 0,
      bestWeightedScore: 0,
    };
  }

  const firstPoint = points[0];
  const latestPoint = points[points.length - 1];
  const highestTierIndex = Math.max(...points.map((p) => p.tierIndex));
  const bestWeightedScore = Math.max(...points.map((p) => p.weightedScore));

  return {
    points,
    totalAttempts: points.length,
    firstPoint,
    latestPoint,
    tierDelta: latestPoint.tierIndex - firstPoint.tierIndex,
    scoreDelta: latestPoint.weightedScore - firstPoint.weightedScore,
    highestTierIndex,
    bestWeightedScore,
  };
}

export function formatElapsedTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
