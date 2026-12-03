import rawData from "./hsk3Data.json";

export interface HskWord {
  word: string;
  pinyin: string;
  en: string;
  th: string;
  example: string;
  exampleTh: string;
}

export const hsk3Data: HskWord[] = rawData as HskWord[];
export const mockHsk3Data = hsk3Data;
