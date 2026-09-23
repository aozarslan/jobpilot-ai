import bcrypt from "bcryptjs";
import readline from "node:readline";
import { Writable } from "node:stream";

let muted = false;
const out = new Writable({
  write(chunk, enc, cb) {
    if (!muted) process.stdout.write(chunk, enc as BufferEncoding);
    cb();
  },
});
const rl = readline.createInterface({ input: process.stdin, output: out, terminal: true });

function ask(q: string): Promise<string> {
  return new Promise((res) => {
    process.stdout.write(q);
    muted = true;
    rl.question("", (a) => {
      muted = false;
      process.stdout.write("\n");
      res(a);
    });
  });
}

const pw = await ask("Password: ");
const pw2 = await ask("Repeat password: ");
rl.close();

if (!pw || pw !== pw2) {
  console.error("Passwords are empty or don't match.");
  process.exit(1);
}
if (pw.length < 12) {
  console.error("Use at least 12 characters.");
  process.exit(1);
}
console.log(await bcrypt.hash(pw, 12));
