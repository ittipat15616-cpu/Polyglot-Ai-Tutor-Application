import rawData from "./hsk2Data.json";

export const hsk2Data = rawData as Array<{
  word: string;
  pinyin: string;
  th: string;
  en: string;
  example: string;
  exampleTh: string;
}>;
