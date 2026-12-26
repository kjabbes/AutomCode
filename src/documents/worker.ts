import { parentPort, workerData } from 'node:worker_threads';
import { closeNetwork } from '../net/guard';
import { readDocument } from './read';
import type { DocumentFormat } from './text';

// Reads one document, in a thread of its own (reader.ts). The file can come from anywhere, and nothing that is in it can
// reach a network from here.
closeNetwork();
// in a damaged PDF, PDF.js goes on after a mistake, but leaves promises behind that nobody listens to
process.on('unhandledRejection', () => undefined);

const { data, format } = workerData as { data: Uint8Array; format: DocumentFormat };
void readDocument(Buffer.from(data.buffer, data.byteOffset, data.byteLength), format).then((reading) => parentPort?.postMessage(reading));
