import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';

/** One mail as it came over the wire. */
export type Received = {
  /** the envelope, which is where the mail really goes */
  from: string;
  to: string[];
  headers: Record<string, string>;
  text: string;
  /** all of it, headers and body, before anything is decoded */
  raw: string;
};

/**
 * A mail server for the tests: it speaks enough SMTP to take a mail, on
 * 127.0.0.1 only, and passes nothing on. `refuse` answers a command with an
 * error instead.
 */
export class TestSmtp {
  mails: Received[] = [];
  /** `AUTH PLAIN` as user and password, when the client signed in */
  logins: Array<{ user: string; password: string }> = [];
  refuse: ((command: string) => string | null) | null = null;
  private server: Server | null = null;
  private sockets = new Set<Socket>();

  async start(port = 0): Promise<number> {
    this.server = createServer((socket) => this.talk(socket));
    await new Promise<void>((resolve) => this.server!.listen(port, '127.0.0.1', resolve));
    return (this.server.address() as AddressInfo).port;
  }

  async stop() {
    for (const socket of this.sockets) socket.destroy();
    await new Promise((resolve) => this.server?.close(resolve));
  }

  reset() {
    this.mails = [];
    this.logins = [];
    this.refuse = null;
  }

  private talk(socket: Socket) {
    this.sockets.add(socket);
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('error', () => {});
    let buffer = '';
    let from = '';
    let to: string[] = [];
    let data = false;
    const say = (line: string) => socket.write(`${line}\r\n`);
    say('220 test ESMTP');
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('latin1');
      for (;;) {
        const end = data ? buffer.indexOf('\r\n.\r\n') : buffer.indexOf('\r\n');
        if (end < 0) return;
        const part = buffer.slice(0, end);
        buffer = buffer.slice(end + (data ? 5 : 2));
        if (data) {
          data = false;
          this.mails.push(parse(from, to, part));
          say('250 taken');
          continue;
        }
        const refused = this.refuse?.(part);
        if (refused) {
          say(refused);
          continue;
        }
        const command = part.toUpperCase();
        if (command.startsWith('EHLO')) say('250-test\r\n250 AUTH PLAIN');
        else if (command === 'STARTTLS') say('502 no such thing');
        else if (command.startsWith('AUTH PLAIN')) {
          const [, user, password] = Buffer.from(part.slice(11), 'base64')
            .toString('utf8')
            .split('\0');
          this.logins.push({ user, password });
          say('235 in');
        } else if (command.startsWith('MAIL FROM')) {
          from = /<(.*)>/.exec(part)![1];
          to = [];
          say('250 ok');
        } else if (command.startsWith('RCPT TO')) {
          to.push(/<(.*)>/.exec(part)![1]);
          say('250 ok');
        } else if (command === 'DATA') {
          data = true;
          say('354 go on');
        } else if (command === 'QUIT') {
          say('221 bye');
          socket.end();
        } else say('250 ok');
      }
    });
  }
}

function parse(from: string, to: string[], raw: string): Received {
  const split = raw.indexOf('\r\n\r\n');
  const headers: Record<string, string> = {};
  for (const line of raw
    .slice(0, split)
    .replace(/\r\n[ \t]+/g, ' ')
    .split('\r\n')) {
    const colon = line.indexOf(':');
    const name = line.slice(0, colon).toLowerCase();
    // a header that is there twice would be an injected one
    if (name in headers) throw new Error(`two headers ${name}`);
    headers[name] = line.slice(colon + 1).trim();
  }
  // a line that began with a dot was sent with two
  const body = raw
    .slice(split + 2)
    .replace(/\r\n\.\./g, '\r\n.')
    .slice(2);
  const text =
    headers['content-transfer-encoding'] === 'quoted-printable'
      ? Buffer.from(
          body
            .replace(/=\r\n/g, '')
            .replace(/=([0-9A-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))),
          'latin1',
        ).toString('utf8')
      : body;
  return { from, to, headers, text: text.replace(/\r\n/g, '\n'), raw };
}
