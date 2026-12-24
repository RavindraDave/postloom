import { createSocket } from 'node:dgram';

/**
 * A tiny DNS server for text records, so tests never ask the real internet.
 * Names it doesn't know don't exist.
 */
export async function startTestDnsServer(records: Record<string, string[]>) {
  const asked: string[] = [];
  const socket = createSocket('udp4');
  socket.on('message', (query, from) => {
    const labels: string[] = [];
    let at = 12;
    for (let length = query[at] ?? 0; length > 0; length = query[at] ?? 0) {
      labels.push(query.toString('latin1', at + 1, at + 1 + length));
      at += 1 + length;
    }
    const question = query.subarray(12, at + 5);
    const name = labels.join('.').toLowerCase();
    asked.push(name);
    const texts = records[name];
    const answers = (texts ?? []).map((text) => {
      const pieces = (text.match(/.{1,200}/g) ?? ['']).map((piece) =>
        Buffer.concat([Buffer.from([piece.length]), Buffer.from(piece, 'latin1')]),
      );
      const data = Buffer.concat(pieces);
      // The name (pointing back at the question), TXT, internet, a minute, the text.
      const head = Buffer.from([0xc0, 0x0c, 0, 16, 0, 1, 0, 0, 0, 60, 0, 0]);
      head.writeUInt16BE(data.length, 10);
      return Buffer.concat([head, data]);
    });
    const header = Buffer.alloc(12);
    query.copy(header, 0, 0, 2);
    header.writeUInt16BE(texts ? 0x8180 : 0x8183, 2);
    header.writeUInt16BE(1, 4);
    header.writeUInt16BE(answers.length, 6);
    socket.send(Buffer.concat([header, question, ...answers]), from.port, from.address);
  });
  await new Promise<void>((resolve) => {
    socket.bind(0, '127.0.0.1', resolve);
  });
  return {
    address: `127.0.0.1:${String(socket.address().port)}`,
    /** Every name asked for so far. */
    asked,
    close: () =>
      new Promise<void>((resolve) => {
        socket.close(() => {
          resolve();
        });
      }),
  };
}
