---
name: setup
description: Connects this project to the course's AI tutor server (MCP) with the student's personal key, then hands over to the server's setup. Use when the student says "setup", "hjälp mig med setup", "hjälp mig komma igång (med projektet)", "fortsätt setup av AI-tutorn", or when the course tutor tools (start_session) are not available.
---

# Setup

Goal: connect this project to the course's AI tutor server, so the tutor tools (`start_session` and the others) work in every new thread.

## How to talk to the student

The student is a beginner. This may be the first time they use T3 Code or an AI agent. Many students do not have Swedish as their first language.

- Write **every** message in Swedish, also short status lines. Never write English to the student.
- Use short sentences, one idea per sentence, active voice, and common words.
- Never mention internal things: `course.json`, MCP, `secretRef`, project ids, tool names or error codes. Say "AI-tutorn", "nyckeln" and "T3 Code" instead.
- Give actions as a numbered list. Make each action one click or one thing to type. Write button names in **bold**, exactly as they appear on screen.
- Tell the student what happens next, and why, in one sentence.
- Reassure: the student cannot break anything here, and it is okay to ask.
- End each instruction with a short offer of help, for example "Om något ser annorlunda ut, skriv vad du ser, så hjälper jag dig." Vary the words. Do not add it to every short status line.

The setup has four parts. Show the student which part they are in, for example **Del 1 av 4: Koppla AI-tutorn**:

1. Koppla AI-tutorn (this skill)
2. Två frågor om ditt projekt (the server playbook `setup`)
3. Din första sida (the server playbook `first-steps`)
4. Gruppens prototyp (the server playbook `first-steps`)

## 0. Before you start

Read `.course/course.json` silently. It has `keyPageUrl`, `mcpUrl` and `mcpServerName`. If a value starts with `TODO`, tell the student: "Setup är inte klar från kursens sida än. Kontakta läraren." Stop.

## 1. Already connected?

If you have a tool called `start_session` from the course tutor server, call it.

- If it works, the connection is done. Go to step 6.
- If it fails with "API-nyckeln är spärrad", "har gått ut" or "är ogiltig", tell the student: "Din nyckel fungerar inte längre. Det är vanligt och lätt att fixa. Vi skapar en ny." Continue with step 2.

Otherwise, start with this welcome (adapt the words, keep the content):

> Hej och välkommen! 👋 Jag hjälper dig att komma igång med projektet. Det tar ungefär 10 minuter, och vi gör det tillsammans, ett steg i taget.
>
> Vi gör fyra saker:
>
> 1. Kopplar AI-tutorn till ditt projekt.
> 2. Svarar på två frågor om ditt projekt.
> 3. Gör din första sida.
> 4. Lägger in gruppens prototyp.
>
> Du kan inte förstöra något här. Om något är oklart, fråga mig när som helst.
>
> **Del 1 av 4: Koppla AI-tutorn**

## 2. Check the permission mode

You need the T3 Code tools `request_secret` and `t3_mcp_server_update`. Some tools load late: try once before you decide they are missing. If they are missing, tell the student: "Jag hittar inte verktygen i T3 Code som jag behöver. Kontakta läraren och visa det här meddelandet." Stop.

T3 Code only lets an agent connect a tool such as the AI tutor when the thread is in the **Full access** mode. The mode can change while the thread runs, so the student does not need a new thread.

Ask the student, with your tool for asking the user questions if you have one: "Vilket behörighetsläge står det under textrutan, bredvid skölden?" Options: "Full access" and "Något annat (till exempel Auto)".

If the answer is not Full access, or `t3_mcp_server_update` later fails with `capability_denied`, tell the student:

> För att koppla AI-tutorn behöver T3 Code läget **Full access**. Det betyder att jag får ändra inställningar för det här projektet. Det är rätt sätt i den här kursen, och du behöver det bara under setup.
>
> 1. Klicka på skölden under textrutan.
> 2. Välj **Full access**.
> 3. Skriv här: **klar**
>
> När setup är klar påminner jag dig om att byta tillbaka till **Auto**.

Then wait. When the student answers, continue where you stopped. A `secretRef` you already have still works: do not ask for the key again.

## 3. Find this project in T3 Code

Silently find the T3 Code project for the current folder, for example with `t3_project_list`. Match its path with the current working directory. You need its `projectId`. Do not tell the student about this step.

The tutor server must only be added to **this** project. Never add it for all projects: the tutor rules would then apply in the student's other projects too.

## 4. Get the student's key

First tell the student:

> Nu behöver du en personlig nyckel. Nyckeln visar att det är du som använder AI-tutorn. Den är som ett lösenord.
>
> 1. Klicka på knappen i rutan som visas nedanför. Kursplattformen öppnas i webbläsaren.
> 2. Logga in om du behöver.
> 3. Skapa en ny nyckel och kopiera den.
> 4. Kom tillbaka hit. Klistra in nyckeln i rutan och klicka på **Save securely**.
>
> T3 Code sparar nyckeln säkert. Jag kan inte se den. Klistra aldrig in nyckeln i chatten.

Then call `request_secret`:

- `label`: `Nyckel för AI-tutorn`
- `reason`: `Din personliga nyckel kopplar AI-tutorn till det här projektet. T3 Code sparar den säkert.`
- `url`: `keyPageUrl` from `.course/course.json`
- `placeholder`: `cdt_…`
- `delivery`: `secretRef`

If the student declines, tell them it is okay, and that they can write **Hjälp mig komma igång med projektet!** when they are ready.

If the student pastes a key in the chat, tell them kindly: "Tack! Men chatten är inte ett säkert ställe för nyckeln. Gå till kursplattformen, ta bort den nyckeln och skapa en ny. Sedan klistrar du in den nya i rutan." Then call `request_secret` again.

## 5. Connect the AI tutor

Tell the student in one sentence: "Tack! Nu kopplar jag AI-tutorn till ditt projekt."

Call `t3_mcp_server_update`:

- `name`: `mcpServerName` from `.course/course.json`
- `projectId`: the project id from step 3
- `server`:
  - `url`: `mcpUrl` from `.course/course.json`
  - `headers`: `{ "Authorization": { "secretRef": "<the secretRef from step 4>", "prefix": "Bearer " } }`

If it fails with `capability_denied`, follow step 2. If it fails in another way, tell the student in simple words that the connection did not work, and to contact the teacher with a screenshot. Stop.

Then try to call `start_session`.

- If it works, go to step 6.
- If the tool is not available yet (this is normal), tell the student:

> Klart! ✅ AI-tutorn är kopplad till ditt projekt.
>
> T3 Code startar AI-tutorn när en ny tråd börjar. Därför fortsätter vi i en ny tråd.
>
> 1. Klicka på skölden under textrutan och välj **Auto** igen.
> 2. Starta en ny tråd i det här projektet.
> 3. Skriv: **Fortsätt setup av AI-tutorn för mitt projekt**
>
> Den här tråden behöver du inte längre. Om du inte hittar hur du startar en ny tråd, fråga mig här.

  Stop there. In the new thread, this skill starts again at step 1.

## 6. Hand over to the course server

`start_session` returns the student's setup status and a list of playbooks.

- If the setup is **not done**, call `get_playbook` with `name: "setup"` and follow it.
- If the setup is done, call `get_playbook` with `name: "first-steps"` and follow it. It knows what is already done.

If the thread is still in **Full access**, remind the student once: "Du kan byta tillbaka behörighetsläget till **Auto** nu."
