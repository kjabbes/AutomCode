/** The processor time of this process so far, in milliseconds. The clock would also count what else a busy PC does meanwhile. */
export const cpuMs = (): number => process.cpuUsage().user / 1000;
