import rawData from "./hsk5Data.json";

export interface HskWord {
  word: string;
  pinyin: string;
  en: string;
  th: string;
  example: string;
  exampleTh: string;
}

export const HSK5_WORDS: HskWord[] = rawData as HskWord[];
export const hsk5Data = HSK5_WORDS;
