import { parentPort, workerData } from "node:worker_threads";
import { PDFParse } from "pdf-parse";

const parser = new PDFParse({ data: workerData });
try {
  const result = await parser.getText({ first: 20 });
  parentPort.postMessage(result.text.slice(0, 50_000));
} finally {
  await parser.destroy();
}
