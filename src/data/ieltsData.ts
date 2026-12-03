import rawData from "./ieltsData.json";

export const ieltsData = rawData as Record<string, Array<{
  word: string;
  type: string;
  phonetic: string;
  th: string;
  example: string;
  example_th: string;
}>>;
