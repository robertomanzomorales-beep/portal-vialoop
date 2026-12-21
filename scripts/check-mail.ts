import { checkMailAccounts } from "../src/lib/mail-check";

async function checkMail() {
  const results = await checkMailAccounts();
  for (const result of results) console.info(result.name, result.status);
  if (results.some((result) => !result.ok)) process.exitCode = 1;
}

void checkMail();
