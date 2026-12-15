import {
  PLACEMENT_SERIES_CATALOG,
  PlacementLang,
  PlacementQuestion,
  PlacementSeriesMeta,
  PlacementSet,
  PlacementSetSummary,
} from '../../types/placement';

const LETTER_REF_REGEX =
  /(?:ข้อ\s*[ABCD]|ส่วน\s*[ABCD]|\b[ABCD]\s*ถูกต้อง|\b[ABCD]\s*ขาด|\b[ABCD]\s*ผิด)/;

/**
 * Deterministically reorders options (and matching optionsPinyin) so that
 * every 30-question set achieves a balanced A/B/C/D answer distribution
 * (~7-8 per letter) without ever changing questions whose explanation
 * explicitly references option letters (e.g., error-identification items).
 *
 * Because the permutation is purely deterministic per set & questionNumber,
 * saved answersMap choice indices remain 100% consistent across sessions/devices.
 */
export function balanceSetChoices(rawSet: PlacementSet): PlacementSet {
  const seedOffset = (rawSet.lang === 'CN' ? 2 : 0) + rawSet.setNumber;
  const counts = [0, 0, 0, 0];

  const fixedIndices = new Set<number>();
  rawSet.questions.forEach((q, idx) => {
    if (LETTER_REF_REGEX.test(q.explanationTh)) {
      fixedIndices.add(idx);
      counts[q.correctIndex] += 1;
    }
  });

  const balancedQuestions: PlacementQuestion[] = rawSet.questions.map((q, idx) => {
    if (fixedIndices.has(idx)) {
      return q;
    }

    const preferredOrder = [0, 1, 2, 3].map((k) => (k + idx * 3 + seedOffset) % 4);
    let targetIdx = preferredOrder[0];
    for (const candidate of preferredOrder) {
      if (counts[candidate] < counts[targetIdx]) {
        targetIdx = candidate;
      }
    }
    counts[targetIdx] += 1;

    if (targetIdx === q.correctIndex) {
      return q;
    }

    const perm: [number, number, number, number] = [0, 1, 2, 3];
    const origCorrect = q.correctIndex;
    perm[targetIdx] = origCorrect;
    perm[origCorrect] = targetIdx;

    const others = [0, 1, 2, 3].filter((p) => p !== targetIdx && p !== origCorrect);
    if (others.length === 2 && (idx + seedOffset) % 2 === 1) {
      const tmp = perm[others[0]];
      perm[others[0]] = perm[others[1]];
      perm[others[1]] = tmp;
    }

    const newOptions: [string, string, string, string] = [
      q.options[perm[0]],
      q.options[perm[1]],
      q.options[perm[2]],
      q.options[perm[3]],
    ];

    const newOptionsPinyin: [string, string, string, string] | undefined = q.optionsPinyin
      ? [
          q.optionsPinyin[perm[0]],
          q.optionsPinyin[perm[1]],
          q.optionsPinyin[perm[2]],
          q.optionsPinyin[perm[3]],
        ]
      : undefined;

    return {
      ...q,
      options: newOptions,
      ...(newOptionsPinyin ? { optionsPinyin: newOptionsPinyin } : {}),
      correctIndex: targetIdx as 0 | 1 | 2 | 3,
    };
  });

  return {
    ...rawSet,
    questions: balancedQuestions,
  };
}

/**
 * Lightweight QA-verified English Placement Set Catalog.
 * Only sets that pass the automated 12-point QA Gate are registered here.
 */
export const EN_PLACEMENT_CATALOG: PlacementSetSummary[] = [
  {
    id: 'en-set-1',
    lang: 'EN',
    setNumber: 1,
    seriesNumber: 1,
    titleTh: 'ชุดที่ 1: มาตรฐานวัดระดับรอบด้าน',
    subtitleTh: 'ชีวิตประจำวัน การทำงาน การเดินทาง และบทวิเคราะห์เชิงวิชาชีพ',
    focusThemeTh: 'ประเมินโครงสร้างหลัก บริบทคำศัพท์ และการตีความแบบครบ 6 ทักษะ',
  },
  {
    id: 'en-set-2',
    lang: 'EN',
    setNumber: 2,
    seriesNumber: 1,
    titleTh: 'ชุดที่ 2: การสื่อสาร ธุรกิจ และสถานการณ์จริง',
    subtitleTh: 'การนัดหมาย การทำงานร่วมกัน บทความสั้น และภาษาทางการ',
    focusThemeTh: 'วัดความแม่นยำในการใช้ภาษาในบริบทสังคมและองค์กรจริง',
  },
  {
    id: 'en-set-3',
    lang: 'EN',
    setNumber: 3,
    seriesNumber: 1,
    titleTh: 'ชุดที่ 3: การเดินทาง สังคม และสื่อร่วมสมัย',
    subtitleTh: 'การแก้ปัญหาเฉพาะหน้า อีเมลข่าวสาร บทความเทคโนโลยี และสำนวน',
    focusThemeTh: 'ทดสอบการตีความจากบริบทจริงและการเลือกโครงสร้างประโยคอย่างเป็นธรรมชาติ',
  },
  {
    id: 'en-set-4',
    lang: 'EN',
    setNumber: 4,
    seriesNumber: 1,
    titleTh: 'ชุดที่ 4: การเรียน วิทยาศาสตร์ และประเด็นโลก',
    subtitleTh: 'ห้องเรียน สุขภาพ สิ่งแวดล้อม งานวิจัย และการวิเคราะห์เชิงเหตุผล',
    focusThemeTh: 'เน้นการอ่านจับใจความ โครงสร้างประโยคซับซ้อน และการใช้คำเชื่อมอย่างแม่นยำ',
  },
  {
    id: 'en-set-5',
    lang: 'EN',
    setNumber: 5,
    seriesNumber: 1,
    titleTh: 'ชุดที่ 5: วัฒนธรรม การตัดสินใจ และภาษาเชิงลึก',
    subtitleTh: 'สถานการณ์ชีวิตจริง บทวิจารณ์ ศิลปวัฒนธรรม และตรรกะภาษาขั้นสูง',
    focusThemeTh: 'ชุดประเมินยืนยันระดับรอบด้าน วัดความละเอียดของนัยยะและระดับภาษา',
  },
  {
    id: 'en-set-6',
    lang: 'EN',
    setNumber: 6,
    seriesNumber: 1,
    titleTh: 'ชุดที่ 6: บ้าน ชุมชน และกิจวัตรประจำวัน',
    subtitleTh: 'การใช้ชีวิตในที่พักอาศัย ประกาศชุมชน การดูแลบ้าน และบทความวิถีเมือง',
    focusThemeTh: 'วัดความแม่นยำด้านโครงสร้างประโยค คำศัพท์ชีวิตประจำวัน และการตีความจากบริบทจริง',
  },
  {
    id: 'en-set-7',
    lang: 'EN',
    setNumber: 7,
    seriesNumber: 1,
    titleTh: 'ชุดที่ 7: การซื้อของ บริการ และสิทธิผู้บริโภค',
    subtitleTh: 'ร้านค้าปลีก การคืนสินค้า บริการลูกค้า รีวิวออนไลน์ และนโยบายผู้บริโภค',
    focusThemeTh: 'วัดทักษะการสื่อสารในสถานการณ์ซื้อขาย การอ่านเงื่อนไขบริการ และการวิเคราะห์เชิงวิพากษ์',
  },
  {
    id: 'en-set-8',
    lang: 'EN',
    setNumber: 8,
    seriesNumber: 1,
    titleTh: 'ชุดที่ 8: เวลาว่าง งานอดิเรก กีฬา และกิจกรรมยามว่าง',
    subtitleTh: 'แผนวันหยุด คอนเสิร์ต การออกกำลังกาย กิจกรรมสร้างสรรค์ และบทวิจารณ์ศิลปะ',
    focusThemeTh: 'ประเมินการใช้ภาษาเล่าประสบการณ์ การวางแผนกิจกรรม และความเข้าใจน้ำเสียงในงานวิจารณ์',
  },
  {
    id: 'en-set-9',
    lang: 'EN',
    setNumber: 9,
    seriesNumber: 1,
    titleTh: 'ชุดที่ 9: การเดินทางในเมือง คมนาคม และแผนการเดินทาง',
    subtitleTh: 'รถไฟฟ้า การบอกทาง ตารางเดินรถ ความปลอดภัยบนถนน และบทความผังเมือง',
    focusThemeTh: 'วัดความแม่นยำในการอ่านประกาศเดินทาง การสื่อสารขณะเดินทาง และตรรกะเชิงนโยบายเมือง',
  },
  {
    id: 'en-set-10',
    lang: 'EN',
    setNumber: 10,
    seriesNumber: 1,
    titleTh: 'ชุดที่ 10: มิตรภาพ ครอบครัว การสื่อสาร และชีวิตยุคใหม่',
    subtitleTh: 'ความสัมพันธ์ในครอบครัว คำแนะนำเพื่อน สมดุลชีวิตการทำงาน และบทความจิตวิทยาสังคม',
    focusThemeTh: 'ชุดปิดซีรีส์ที่ 1 ประเมินการสื่อสารระหว่างบุคคล ความเข้าใจอารมณ์-น้ำเสียง และตรรกะภาษาครบ 6 ระดับ',
  },
  {
    id: 'en-set-11',
    lang: 'EN',
    setNumber: 11,
    seriesNumber: 2,
    titleTh: 'ชุดที่ 11: ชีวิตในออฟฟิศ อีเมล และการประสานงาน',
    subtitleTh: 'การเริ่มงานใหม่ ตารางนัดหมาย อีเมลสั้นในทีม และวัฒนธรรมออฟฟิศ',
    focusThemeTh: 'วัดการใช้ภาษาสื่อสารในสำนักงาน ความสุภาพทางอีเมล และการอ่านประกาศองค์กรครบ 6 ระดับ',
  },
  {
    id: 'en-set-12',
    lang: 'EN',
    setNumber: 12,
    seriesNumber: 2,
    titleTh: 'ชุดที่ 12: การสมัครงาน สัมภาษณ์ และการเติบโตในสายอาชีพ',
    subtitleTh: 'เรซูเม่ การสัมภาษณ์งาน การให้ฟีดแบ็ก การเลื่อนตำแหน่ง และตลาดแรงงานยุคใหม่',
    focusThemeTh: 'ประเมินคำศัพท์สายอาชีพ โครงสร้างเล่าผลงาน และการตอบคำถามสัมภาษณ์อย่างมืออาชีพ',
  },
  {
    id: 'en-set-13',
    lang: 'EN',
    setNumber: 13,
    seriesNumber: 2,
    titleTh: 'ชุดที่ 13: การประชุม การนำเสนอ และการบริหารโครงการ',
    subtitleTh: 'วาระการประชุม การแบ่งงาน เดดไลน์ การแก้คอขวด และรายงานความคืบหน้า',
    focusThemeTh: 'วัดความแม่นยำด้านภาษาการประชุม คำเชื่อมตรรกะการวางแผน และสำนวนการทำงานเป็นทีม',
  },
  {
    id: 'en-set-14',
    lang: 'EN',
    setNumber: 14,
    seriesNumber: 2,
    titleTh: 'ชุดที่ 14: การบริการลูกค้า การขาย และการเจรจาต่อรอง',
    subtitleTh: 'การรับมือข้อร้องเรียน ข้อเสนอราคา สัญญาคู่ค้า และกลยุทธ์การเจรจา',
    focusThemeTh: 'ทดสอบระดับภาษาทางการ การต่อรองอย่างมีชั้นเชิง และการอ่านเงื่อนไขทางธุรกิจ',
  },
  {
    id: 'en-set-15',
    lang: 'EN',
    setNumber: 15,
    seriesNumber: 2,
    titleTh: 'ชุดที่ 15: ภาวะผู้นำ นโยบายองค์กร และการทำงานยุคใหม่',
    subtitleTh: 'การทำงานแบบไฮบริด วัฒนธรรมองค์กร จริยธรรมธุรกิจ และบทวิเคราะห์การบริหาร',
    focusThemeTh: 'ประเมินความเข้าใจโครงสร้างซับซ้อน น้ำเสียงผู้บริหาร และตรรกะเชิงกลยุทธ์ระดับ A1–C2',
  },
  {
    id: 'en-set-16',
    lang: 'EN',
    setNumber: 16,
    seriesNumber: 2,
    titleTh: 'ชุดที่ 16: การตลาด แบรนด์ และการสื่อสารองค์กร',
    subtitleTh: 'แคมเปญโฆษณา สื่อสังคมองค์กร การเปิดตัวสินค้า และการรับมือข่าวสาร',
    focusThemeTh: 'วัดคำศัพท์ด้านการตลาด น้ำเสียงสื่อสารแบรนด์ และการวิเคราะห์กลยุทธ์ผู้บริโภคครบ 6 ระดับ',
  },
  {
    id: 'en-set-17',
    lang: 'EN',
    setNumber: 17,
    seriesNumber: 2,
    titleTh: 'ชุดที่ 17: โลจิสติกส์ ซัพพลายเชน และการผลิต',
    subtitleTh: 'คลังสินค้า การจัดส่งระหว่างประเทศ การคุมคุณภาพ และการบริหารความเสี่ยงห่วงโซ่อุปทาน',
    focusThemeTh: 'ประเมินคำศัพท์ปฏิบัติการ เงื่อนไขเวลา-ขั้นตอน และบทความวิเคราะห์ซัพพลายเชน',
  },
  {
    id: 'en-set-18',
    lang: 'EN',
    setNumber: 18,
    seriesNumber: 2,
    titleTh: 'ชุดที่ 18: บัญชี งบประมาณ และการเงินองค์กร',
    subtitleTh: 'ใบเสร็จ ใบแจ้งหนี้ งบรายไตรมาส การลดต้นทุน และการตรวจสอบทางการเงิน',
    focusThemeTh: 'วัดความแม่นยำคำศัพท์การเงินธุรกิจ โครงสร้างรายงานตัวเลข และการตีความเชิงวิเคราะห์',
  },
  {
    id: 'en-set-19',
    lang: 'EN',
    setNumber: 19,
    seriesNumber: 2,
    titleTh: 'ชุดที่ 19: สตาร์ทอัพ ผู้ประกอบการ และนวัตกรรมธุรกิจ',
    subtitleTh: 'การเริ่มต้นธุรกิจ การนำเสนอนักลงทุน ต้นแบบสินค้า และการขยายตลาด',
    focusThemeTh: 'ทดสอบภาษาการเล่าวิสัยทัศน์ธุรกิจ คำเชื่อมตรรกะเชิงกลยุทธ์ และสำนวนผู้ประกอบการ',
  },
  {
    id: 'en-set-20',
    lang: 'EN',
    setNumber: 20,
    seriesNumber: 2,
    titleTh: 'ชุดที่ 20: กฎระเบียบ ความเสี่ยง และความยั่งยืนในองค์กร',
    subtitleTh: 'สัญญาพื้นฐาน ความปลอดภัยข้อมูล ธรรมาภิบาล ESG และบทวิเคราะห์ธุรกิจระยะยาว',
    focusThemeTh: 'ชุดปิดซีรีส์ที่ 2 ประเมินความแม่นยำภาษาทางการ ตรรกะเชิงนโยบาย และความละเอียดของระดับภาษา',
  },
];

/**
 * Lightweight QA-verified Chinese Placement Set Catalog.
 * Only sets that pass the automated 12-point QA Gate are registered here.
 */
export const CN_PLACEMENT_CATALOG: PlacementSetSummary[] = [
  {
    id: 'cn-set-1',
    lang: 'CN',
    setNumber: 1,
    seriesNumber: 1,
    titleTh: 'ชุดที่ 1: มาตรฐานวัดระดับ HSK รอบด้าน',
    subtitleTh: 'ชีวิตประจำวัน ไวยากรณ์หลัก บทความสั้น และภาษาเขียนระดับสูง',
    focusThemeTh: 'ประเมินตั้งแต่ประโยคพื้นฐาน HSK 1 (มีพินอิน) ไปจนถึงการตีความและสำนวน HSK 6',
  },
  {
    id: 'cn-set-2',
    lang: 'CN',
    setNumber: 2,
    seriesNumber: 1,
    titleTh: 'ชุดที่ 2: การเดินทาง สังคม และการทำงาน',
    subtitleTh: 'บทสนทนาจริง การซื้อของ การทำงานร่วมกัน และบทวิเคราะห์ร่วมสมัย',
    focusThemeTh: 'วัดการใช้คำลักษณนาม บทเสริมกริยา คำเชื่อม และการแยกคำใกล้เคียงความหมาย',
  },
  {
    id: 'cn-set-3',
    lang: 'CN',
    setNumber: 3,
    seriesNumber: 1,
    titleTh: 'ชุดที่ 3: การเรียน สุขภาพ และชีวิตยุคใหม่',
    subtitleTh: 'การเรียนภาษา การดูแลสุขภาพ เทคโนโลยี และบทความเชิงวิเคราะห์',
    focusThemeTh: 'วัดความเข้าใจบริบทการสื่อสาร คำกริยาเชิงซ้อน และตรรกะภาษาเขียน',
  },
  {
    id: 'cn-set-4',
    lang: 'CN',
    setNumber: 4,
    seriesNumber: 1,
    titleTh: 'ชุดที่ 4: วัฒนธรรม อาหาร และธุรกิจจีน',
    subtitleTh: 'มารยาทสังคม อาหารพื้นถิ่น อีเมลองค์กร และบทความเศรษฐกิจ',
    focusThemeTh: 'วัดความแม่นยำด้านสำนวน ระดับภาษาทางการ และความเข้าใจเชิงลึก',
  },
  {
    id: 'cn-set-5',
    lang: 'CN',
    setNumber: 5,
    seriesNumber: 1,
    titleTh: 'ชุดที่ 5: ประเมินยืนยันระดับและภาษาเชิงลึก',
    subtitleTh: 'สถานการณ์ชีวิตจริง สื่อสารข้ามวัฒนธรรม สิ่งแวดล้อม และบทวิพากษ์',
    focusThemeTh: 'ชุดตรวจสอบความสม่ำเสมอข้ามชุด ครอบคลุมทุกมิติภาษาจีน HSK 1–6',
  },
  {
    id: 'cn-set-6',
    lang: 'CN',
    setNumber: 6,
    seriesNumber: 1,
    titleTh: 'ชุดที่ 6: บ้าน ชุมชน และกิจวัตรประจำวัน',
    subtitleTh: 'การเช่าบ้าน ชุมชนที่อยู่อาศัย งานบ้าน และวิถีชีวิตในเมืองจีน',
    focusThemeTh: 'วัดความแม่นยำโครงสร้างประโยค คำลักษณนาม บทสนทนาในบ้าน และบทความวิถีชุมชน',
  },
  {
    id: 'cn-set-7',
    lang: 'CN',
    setNumber: 7,
    seriesNumber: 1,
    titleTh: 'ชุดที่ 7: การซื้อของ ช้อปปิ้งออนไลน์ และบริการลูกค้า',
    subtitleTh: 'ตลาด ซูเปอร์มาร์เก็ต อีคอมเมิร์ซ การเคลมสินค้า และพฤติกรรมผู้บริโภค',
    focusThemeTh: 'ทดสอบภาษาการซื้อขาย การต่อรอง อ่านเงื่อนไขบริการ และการวิเคราะห์ตลาดผู้บริโภค',
  },
  {
    id: 'cn-set-8',
    lang: 'CN',
    setNumber: 8,
    seriesNumber: 1,
    titleTh: 'ชุดที่ 8: เวลาว่าง งานอดิเรก กีฬา และกิจกรรมยามว่าง',
    subtitleTh: 'การออกกำลังกาย ดนตรี นิทรรศการ แผนวันหยุด และบทความศิลปวัฒนธรรม',
    focusThemeTh: 'ประเมินการเล่าประสบการณ์ งานอดิเรก โครงสร้างเสริมความหมาย และสำนวนเปรียบเทียบ',
  },
  {
    id: 'cn-set-9',
    lang: 'CN',
    setNumber: 9,
    seriesNumber: 1,
    titleTh: 'ชุดที่ 9: การเดินทางในเมือง คมนาคม และแผนการเดินทาง',
    subtitleTh: 'รถไฟความเร็วสูง รถไฟฟ้า การถามทาง ป้ายประกาศ และบทความการวางผังเมือง',
    focusThemeTh: 'วัดความเข้าใจคำบอกทิศทาง กริยาบอกทิศทาง การอ่านประกาศ และตรรกะเชิงระบบ',
  },
  {
    id: 'cn-set-10',
    lang: 'CN',
    setNumber: 10,
    seriesNumber: 1,
    titleTh: 'ชุดที่ 10: มิตรภาพ ครอบครัว การสื่อสาร และชีวิตยุคใหม่',
    subtitleTh: 'ความสัมพันธ์ในครอบครัว มารยาทสังคม การปรับตัว และบทความจิตวิทยาร่วมสมัย',
    focusThemeTh: 'ชุดปิดซีรีส์ที่ 1 ประเมินความละเอียดอ่อนของน้ำเสียง สำนวนสุภาษิต และภาษาเขียนระดับสูง',
  },
  {
    id: 'cn-set-11',
    lang: 'CN',
    setNumber: 11,
    seriesNumber: 2,
    titleTh: 'ชุดที่ 11: ชีวิตในออฟฟิศ อีเมล และการประสานงาน',
    subtitleTh: 'การเริ่มงานใหม่ ตารางนัดหมาย อีเมลในทีม และมารยาทสำนักงานจีน',
    focusThemeTh: 'วัดภาษาสื่อสารในที่ทำงาน คำศัพท์สำนักงาน บทสนทนาประสานงาน และบทความองค์กร HSK 1–6',
  },
  {
    id: 'cn-set-12',
    lang: 'CN',
    setNumber: 12,
    seriesNumber: 2,
    titleTh: 'ชุดที่ 12: การสมัครงาน สัมภาษณ์ และการเติบโตในสายอาชีพ',
    subtitleTh: 'ประวัติส่วนตัว การสัมภาษณ์งาน การประเมินผล และการพัฒนาตนเองในอาชีพ',
    focusThemeTh: 'ประเมินคำศัพท์สายอาชีพ โครงสร้างเล่าผลงาน และการตอบสัมภาษณ์อย่างมืออาชีพ',
  },
  {
    id: 'cn-set-13',
    lang: 'CN',
    setNumber: 13,
    seriesNumber: 2,
    titleTh: 'ชุดที่ 13: การประชุม การนำเสนอ และการบริหารโครงการ',
    subtitleTh: 'วาระการประชุม การแบ่งงาน เดดไลน์ การแก้ปัญหาโครงการ และรายงานความคืบหน้า',
    focusThemeTh: 'วัดความแม่นยำด้านภาษาการประชุม คำเชื่อมตรรกะการวางแผน และสำนวนการทำงานเป็นทีม',
  },
  {
    id: 'cn-set-14',
    lang: 'CN',
    setNumber: 14,
    seriesNumber: 2,
    titleTh: 'ชุดที่ 14: การบริการลูกค้า การขาย และการเจรจาต่อรอง',
    subtitleTh: 'การรับมือข้อร้องเรียน ใบเสนอราคา สัญญาคู่ค้า และศิลปะการเจรจาธุรกิจ',
    focusThemeTh: 'ทดสอบระดับภาษาทางการ การเจรจาอย่างมีชั้นเชิง และการอ่านเงื่อนไขทางธุรกิจ',
  },
  {
    id: 'cn-set-15',
    lang: 'CN',
    setNumber: 15,
    seriesNumber: 2,
    titleTh: 'ชุดที่ 15: ภาวะผู้นำ นโยบายองค์กร และการทำงานยุคใหม่',
    subtitleTh: 'การทำงานแบบยืดหยุ่น วัฒนธรรมองค์กร ธรรมาภิบาล และบทวิเคราะห์การบริหาร',
    focusThemeTh: 'ประเมินโครงสร้างประโยคซับซ้อน น้ำเสียงผู้บริหาร และสำนวนระดับสูงครบ HSK 1–6',
  },
  {
    id: 'cn-set-16',
    lang: 'CN',
    setNumber: 16,
    seriesNumber: 2,
    titleTh: 'ชุดที่ 16: การตลาด แบรนด์ และการสื่อสารองค์กร',
    subtitleTh: 'แคมเปญโฆษณา สื่อสังคมองค์กร การเปิดตัวสินค้า และการรับมือข่าวสาร',
    focusThemeTh: 'วัดคำศัพท์ด้านการตลาด น้ำเสียงสื่อสารแบรนด์ และการวิเคราะห์พฤติกรรมผู้บริโภคครบ HSK 1–6',
  },
  {
    id: 'cn-set-17',
    lang: 'CN',
    setNumber: 17,
    seriesNumber: 2,
    titleTh: 'ชุดที่ 17: โลจิสติกส์ ซัพพลายเชน และการผลิต',
    subtitleTh: 'คลังสินค้า การจัดส่งระหว่างประเทศ การควบคุมคุณภาพ และการบริหารความเสี่ยงห่วงโซ่อุปทาน',
    focusThemeTh: 'ประเมินคำศัพท์ปฏิบัติการ โครงสร้างขั้นตอน-เงื่อนไข และบทความวิเคราะห์ซัพพลายเชน HSK 1–6',
  },
  {
    id: 'cn-set-18',
    lang: 'CN',
    setNumber: 18,
    seriesNumber: 2,
    titleTh: 'ชุดที่ 18: บัญชี งบประมาณ และการเงินองค์กร',
    subtitleTh: 'ใบเสร็จ ใบแจ้งหนี้ งบรายไตรมาส การควบคุมต้นทุน และการตรวจสอบทางการเงิน',
    focusThemeTh: 'วัดความแม่นยำคำศัพท์การเงินธุรกิจ โครงสร้างรายงานตัวเลข และการตีความเชิงวิเคราะห์ HSK 1–6',
  },
  {
    id: 'cn-set-19',
    lang: 'CN',
    setNumber: 19,
    seriesNumber: 2,
    titleTh: 'ชุดที่ 19: สตาร์ทอัพ ผู้ประกอบการ และนวัตกรรมธุรกิจ',
    subtitleTh: 'การเริ่มต้นธุรกิจ การนำเสนอนักลงทุน ต้นแบบสินค้า และการขยายตลาด',
    focusThemeTh: 'ทดสอบภาษาการเล่าวิสัยทัศน์ธุรกิจ คำเชื่อมตรรกะเชิงกลยุทธ์ และสำนวนผู้ประกอบการ HSK 1–6',
  },
  {
    id: 'cn-set-20',
    lang: 'CN',
    setNumber: 20,
    seriesNumber: 2,
    titleTh: 'ชุดที่ 20: กฎระเบียบ ความเสี่ยง และความยั่งยืนในองค์กร',
    subtitleTh: 'สัญญาพื้นฐาน ความปลอดภัยข้อมูล ธรรมาภิบาล ESG และบทวิเคราะห์ธุรกิจระยะยาว',
    focusThemeTh: 'ชุดปิดซีรีส์ที่ 2 ประเมินภาษาทางการระดับสูง ตรรกะเชิงนโยบาย และความละเอียดของสำนวน HSK 1–6',
  },
];

export function getPlacementSetCatalog(lang: PlacementLang): PlacementSetSummary[] {
  return lang === 'CN' ? CN_PLACEMENT_CATALOG : EN_PLACEMENT_CATALOG;
}

export function getAvailableSetNumbers(lang: PlacementLang): number[] {
  return getPlacementSetCatalog(lang)
    .map((s) => s.setNumber)
    .sort((a, b) => a - b);
}

export function getPlacementSetSummary(
  lang: PlacementLang,
  setNumber: number
): PlacementSetSummary | undefined {
  return getPlacementSetCatalog(lang).find((s) => s.setNumber === setNumber);
}

/**
 * Returns only the series (out of 1..10) that already have at least one
 * QA-verified set released for the given language.
 */
export function getAvailablePlacementSeries(lang: PlacementLang): Array<
  PlacementSeriesMeta & {
    sets: PlacementSetSummary[];
  }
> {
  const catalog = getPlacementSetCatalog(lang);
  return PLACEMENT_SERIES_CATALOG.map((series) => {
    const sets = catalog
      .filter((s) => s.seriesNumber === series.seriesNumber)
      .sort((a, b) => a.setNumber - b.setNumber);
    return { ...series, sets };
  }).filter((entry) => entry.sets.length > 0);
}

// Vite dynamic lazy-import registry: each set file compiles into its own
// separate async chunk (~25-30 KB) and is downloaded strictly on demand.
const lazySetModules: Record<string, () => Promise<Record<string, unknown>>> =
  typeof import.meta.glob === 'function'
    ? (import.meta.glob('./{en,cn}Set*.ts') as Record<
        string,
        () => Promise<Record<string, unknown>>
      >)
    : {};

const loadedSetCache = new Map<string, PlacementSet>();

function extractPlacementSetFromModule(
  mod: Record<string, unknown>,
  lang: PlacementLang,
  setNumber: number
): PlacementSet | null {
  const expectedExportName = `${lang}_SET_${setNumber}`;
  const direct = mod[expectedExportName];
  if (direct && typeof direct === 'object' && 'questions' in direct) {
    return direct as PlacementSet;
  }
  for (const value of Object.values(mod)) {
    if (
      value &&
      typeof value === 'object' &&
      'questions' in value &&
      Array.isArray((value as PlacementSet).questions)
    ) {
      return value as PlacementSet;
    }
  }
  return null;
}

/**
 * Lazily loads a single QA-verified PlacementSet by language and setNumber,
 * applies deterministic A/B/C/D balancing, and caches it in memory.
 */
export async function loadPlacementSet(
  lang: PlacementLang,
  setNumber: number
): Promise<PlacementSet> {
  const cacheKey = `${lang}-${setNumber}`;
  const cached = loadedSetCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const prefix = lang === 'CN' ? 'cn' : 'en';
  const modulePath = `./${prefix}Set${setNumber}.ts`;
  const loader = lazySetModules[modulePath];

  let mod: Record<string, unknown> | null = null;
  if (loader) {
    mod = await loader();
  } else {
    // Fallback for Node/tsx execution outside Vite bundler
    mod = (await import(/* @vite-ignore */ modulePath)) as Record<string, unknown>;
  }

  const rawSet = mod ? extractPlacementSetFromModule(mod, lang, setNumber) : null;
  if (!rawSet) {
    throw new Error(`ไม่พบข้อมูลข้อสอบ ${lang} ชุดที่ ${setNumber}`);
  }

  const balanced = balanceSetChoices(rawSet);
  loadedSetCache.set(cacheKey, balanced);
  return balanced;
}
