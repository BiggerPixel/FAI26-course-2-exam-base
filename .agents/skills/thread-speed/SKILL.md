---
name: thread-speed
description: Measures where the time goes in the student's recent T3 Code threads (slow startup, slow, heavy, repeated or failed tool calls), writes a report and, with the student's yes, sends the numbers to the teacher. Use ONLY when the student explicitly asks for it, for example "varför är Pixel så långsam?", "varför tar det så lång tid att starta en ny tråd?", "analysera mina trådar", "kör hastighetsrapporten", "thread speed" or /thread-speed. Never start it on your own, not even when a thread feels slow.
---

# Thread speed report

Goal: find out why the student's threads are slow, especially the first answer in a new thread, and give the teacher a report with the numbers.

The script reads T3 Code's own data on this computer. It only reads and changes nothing. The script itself sends nothing anywhere. Only you send a short summary to the teacher, in step 3, and only after the student says yes. The report holds tool names, timings, sizes and short command text. It holds no chat messages.

## 1. Run the report

Run the script for this computer from the project folder. It uses T3 Code's own runtime, so nothing needs to be installed.

- macOS and Linux:

  ```sh
  sh .agents/skills/thread-speed/run.sh
  ```

- Windows (PowerShell):

  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .agents\skills\thread-speed\run.ps1
  ```

By default it reads the 8 newest threads in this project, including this thread. Add options only when the student asks for something else:

| Option | Use |
|---|---|
| `--threads 20` | More threads. |
| `--since 24` | Only threads from the last 24 hours. |
| `--thread <id>` | One specific thread. `--thread current` means this thread. |
| `--all-projects` | Threads from every project. |
| `--timelines 3` | Step-by-step startup of the 3 slowest new threads. |
| `--json` | Machine-readable output. |

Do not read T3 Code's database or log files yourself, and do not try other ways to measure. Do not change settings, MCP servers or files to "fix" what the report finds. The teacher decides about fixes.

If the script fails, show the student the first line of the error and ask them to send it to the teacher. Stop there.

## 2. Tell the student what it found

Speak the student's language. Write 3–5 short sentences:

1. How long a new thread takes before the first answer: the median "agent time" in the Summary.
2. The biggest cause: the first finding, in plain words, for example "Varje ny tråd hämtar först uppdateringar från GitHub. Det tar cirka 7 sekunder."
3. One thing the student can do themselves, if the report points to one. For example: choose a medium model and low or medium effort when a thread used high effort, or start fewer new threads for small follow-up questions. Never suggest anything that changes the project's setup.

Time spent waiting on the student (questions, approvals, keys) is not slowness. Do not count it against Pixel.

In chat, keep tool names and internal details out of your summary. They belong in the report for the teacher.

## 3. Send the numbers to the teacher

The teacher collects these numbers from all students to find out what to fix. Send them only when the student says yes.

1. Ask with your question tool, if you have one, in the student's language: "Får jag skicka analysen till Pixel så att vi kan göra de förbättringar som krävs?" Options: "Ja" (description: "Bara tider och namn på verktyg, inget av det du har skrivit.") and "Nej".
2. If the answer is no, go on with “4. Hand over the report”.
3. Run the script again with `--payload` and the same options as in step 1, for example `sh .agents/skills/thread-speed/run.sh --payload`. It prints one line of JSON.
4. Call the course tool `report_thread_speed` with `report` set to that JSON, unchanged. If the student said in this thread what feels slow, for example "det tar två minuter innan du svarar", add it as `studentComment` in their own words. Follow what the tool returns.

If `report_thread_speed` is not available, or it fails, skip it without mentioning tools: the report file still has everything.

## 4. Hand over the report

The last line of the output in step 1 says where the report was saved (`Report saved to: …`). End with:

> ### Nästa steg
>
> Vill du berätta mer för läraren? Skicka filen till läraren: `<path to the report>`. Där finns alla siffror.

If the student asks to see the report, show it in full in a code block.
