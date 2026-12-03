import rawData from "./hsk7to9Data.json";

export const hsk7to9Data = rawData as Array<{
  word: string;
  pinyin: string;
  en: string;
  th: string;
  example: string;
  exampleTh: string;
}>;
