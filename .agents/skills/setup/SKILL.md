---
name: setup
description: Connects this project to the course's AI tutor server (MCP) with the student's personal key, then hands over to the server's setup. Use when the student says "setup", "hjälp mig med setup", "hjälp mig komma igång", or when the course tutor tools (start_session) are not available.
---

# Setup

Goal: connect this project to the course's AI tutor server, so the tutor tools (`start_session` and the others) work in every new thread.

Talk to the student in simple Swedish: short sentences, one idea per sentence, active voice. Before each tool call that the student must approve, say in one sentence what it does.

Read `.course/course.json` first. It has `keyPageUrl`, `mcpUrl` and `mcpServerName`. If a value starts with `TODO`, tell the student that the setup is not ready, and to contact the teacher. Stop.

## 1. Already connected?

If you have a tool called `start_session` from the course tutor server, call it.

- If it works, the connection is done. Go to step 6.
- If it fails with "API-nyckeln är spärrad", "har gått ut" or "är ogiltig", the student needs a new key. Continue with step 2.

## 2. Check that you can configure T3 Code

You need the T3 Code tools `request_secret` and `t3_mcp_server_update`. Some tools load late: try once before you decide they are missing.

If they are missing, or `t3_mcp_server_update` says the caller is not allowed, tell the student:

> Jag behöver mer behörighet för att kunna koppla AI-tutorn. Byt behörighetsläge i T3 Code till **Default** eller **Full access**. Starta sedan en ny tråd och skriv **setup** igen.

Stop there.

## 3. Find this project in T3 Code

Find the T3 Code project for the current folder, for example with `t3_project_list`. Match its path with the current working directory. You need its `projectId`.

The tutor server must only be added to **this** project. Never add it for all projects: the tutor rules would then apply in the student's other projects too.

## 4. Get the student's key

First tell the student, in Swedish:

> Nu behöver du en personlig nyckel. Klicka på knappen i rutan som visas. Logga in, skapa en nyckel och kopiera den. Kom sedan tillbaka hit och klistra in nyckeln i rutan.

Then call `request_secret`:

- `label`: `Nyckel för AI-tutorn`
- `reason`: `AI-tutorn behöver din personliga nyckel för att koppla det här projektet till kursen.`
- `url`: `keyPageUrl` from `.course/course.json`
- `placeholder`: `cdt_…`
- `delivery`: `secretRef`

Never ask the student to paste the key in the chat. If they do, tell them to revoke that key on the key page and create a new one, because the chat is not a safe place for keys.

## 5. Add the tutor server to this project

Call `t3_mcp_server_update`:

- `name`: `mcpServerName` from `.course/course.json`
- `projectId`: the project id from step 3
- `server`:
  - `url`: `mcpUrl` from `.course/course.json`
  - `headers`: `{ "Authorization": { "secretRef": "<the secretRef from step 4>", "prefix": "Bearer " } }`

If the call fails, show the student the error in simple words, and suggest contacting the teacher. Stop.

Then try to call `start_session`.

- If it works, go to step 6.
- If the tool is not available yet, tell the student:

> Nu är AI-tutorn kopplad. Starta en ny tråd och skriv: **fortsätt med setup**

  Stop there. In the new thread, this skill starts again at step 1.

## 6. Hand over to the course server

`start_session` returns the student's setup status and a list of playbooks.

- If it says the setup is **not done**, call `get_playbook` with `name: "setup"` and follow it.
- If the setup is done, tell the student in one sentence that everything is ready, and that they can write **vad gör jag nu?**
