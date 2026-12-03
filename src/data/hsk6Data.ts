import rawData from "./hsk6Data.json";

export interface HskWord {
  word: string;
  pinyin: string;
  en?: string;
  th: string;
  example: string;
  exampleTh: string;
}

export const hsk6Data: HskWord[] = rawData as HskWord[];
