import { parentPort, workerData } from 'node:worker_threads';
import { closeNetwork } from '../net/guard';
import { readDocument } from './read';
import { type PageRequest, picturePage } from './scan';
import type { DocumentFormat } from './text';

// Reads one document, or makes pictures of one of its pages, in a thread of its own (reader.ts). The file can come from
// anywhere, and nothing that is in it can reach a network from here.
closeNetwork();
// in a damaged PDF, PDF.js goes on after a mistake, but leaves promises behind that nobody listens to
process.on('unhandledRejection', () => undefined);

/** What to do with a file: read it, or make pictures of a page of a PDF. */
export type Task = { format: DocumentFormat } | PageRequest;

const { data, task } = workerData as { data: Uint8Array; task: Task };
const file = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
void ('format' in task ? readDocument(file, task.format) : picturePage(file, task)).then((result) => parentPort?.postMessage(result));
