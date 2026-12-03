import rawData from "./hsk4Data.json";

export const hsk4Data = rawData as Array<{
  word: string;
  pinyin: string;
  en: string;
  th: string;
  example: string;
  exampleTh: string;
}>;
