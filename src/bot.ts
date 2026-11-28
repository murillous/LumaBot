// O bot da Luma aberta: a composição completa, sem plugins extras. Quem o sobe é o `main.ts`; a
// composição em si mora no `luma-bot.ts`, que instâncias com plugins próprios importam.

import { runLumaBot } from '#luma-bot.ts';

await runLumaBot();
