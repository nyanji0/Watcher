'use strict';

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');

const queue = path.join(__dirname, 'queue.json');
const now = () => new Date().toISOString();
const tail = text => text.slice(-4000);
const waiting = output => ({ status: 'waiting_agent', output });

function readQueue() {
  const jobs = JSON.parse(fs.readFileSync(queue, 'utf8').replace(/^\uFEFF/, ''));
  if (!Array.isArray(jobs)) throw new Error('queue.json must contain an array');
  return jobs;
}

function save(jobs) {
  const temp = queue + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(jobs, null, 2) + '\n');
  fs.renameSync(temp, queue);
}

function executable(name) {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const files = dirs.map(dir => path.join(dir.replaceAll('"', ''), name + '.exe'));
  if (name === 'codex') {
    files.push('C:/Users/Admin/AppData/Local/Programs/OpenAI/Codex/bin/codex.exe');
  } else if (name === 'claude') {
    for (const dir of dirs) {
      files.push(path.join(dir, 'node_modules/@anthropic-ai/claude-code/bin/claude.exe'));
    }
  }
  return files.find(file => fs.statSync(file, { throwIfNoEntry: false })?.isFile());
}

function cli(job, flag) {
  const file = executable(job.agent);
  if (!file) return waiting(job.agent + ' 실행 파일을 찾지 못했습니다.');
  const prompt = 'packets 지시서를 읽고 진행해줘: ' + job.packet +
    '. 프로젝트 루트 AGENTS.md 규칙을 따르고, 끝나면 커밋하고 해시를 보고해줘.';
  return new Promise((resolve, reject) => {
    const child = spawn(file, [flag, prompt], {
      cwd: job.project, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8').on('data', chunk => { output = tail(output + chunk); });
    }
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({
      status: code === 0 ? 'done' : 'failed', exitCode: code,
      output: code === 0 ? output : tail(output + '\nExit: ' + (signal || code))
    }));
  });
}

async function ollama(job, packet) {
  const url = 'http://127.0.0.1:11434/api/';
  const options = { redirect: 'error', signal: AbortSignal.timeout(5000) };
  let tags;
  try {
    tags = await fetch(url + 'tags', options);
  } catch (error) {
    return waiting('Ollama 연결 실패: ' + (error.cause || error));
  }
  if (!tags.ok) return waiting('Ollama /tags HTTP ' + tags.status);
  const models = (await tags.json()).models;
  const model = process.env.OLLAMA_MODEL || models[0]?.name;
  if (!model || !models.some(item => item.name === model)) {
    return waiting('Ollama 모델을 찾지 못했습니다: ' + (model || '설치된 모델 없음'));
  }
  const response = await fetch(url + 'generate', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(1800000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, stream: false, prompt: fs.readFileSync(packet, 'utf8') })
  });
  if (!response.ok) throw new Error('HTTP ' + response.status + ' ' + tail(await response.text()));
  const data = await response.json();
  if (!data.response) throw new Error(data.error || 'Empty Ollama response');
  const dir = path.join(__dirname, 'results');
  fs.mkdirSync(dir, { recursive: true });
  const result = path.join(dir, job.id + '.md');
  fs.writeFileSync(result, data.response, { flag: 'wx' });
  return { status: 'done', model, result, output: tail(data.response) };
}

const adapters = {
  codex: job => cli(job, 'exec'),
  claude: job => cli(job, '-p'),
  gemini: () => waiting('Gemini 어댑터는 아직 지원하지 않습니다.'),
  ollama
};

async function runNext(routes = adapters) {
  const jobs = readQueue();
  const job = jobs.find(item => item?.status === 'pending');
  if (!job) return false;
  for (const key of ['finishedAt', 'exitCode', 'model', 'result']) delete job[key];
  Object.assign(job, { id: randomUUID(), agent: job.agent ?? 'codex',
    status: 'running', startedAt: now(), output: '' });
  save(jobs);
  console.log(job.startedAt, job.agent, job.packet, 'running');
  let outcome;
  try {
    if (!Object.hasOwn(routes, job.agent)) {
      outcome = waiting('지원하지 않는 agent: ' + job.agent);
    } else {
      if (!path.isAbsolute(job.project)) throw new Error('project must be an absolute path');
      const packet = fs.realpathSync(path.resolve(job.project, job.packet));
      const rel = path.relative(fs.realpathSync(job.project), packet);
      if (path.isAbsolute(rel) || rel.startsWith('..' + path.sep) || !fs.statSync(packet).isFile()) {
        throw new Error('Invalid project packet');
      }
      outcome = await routes[job.agent](job, packet);
    }
  } catch (error) {
    outcome = { status: 'failed', output: tail(String(error)) };
  }
  const finishedAt = now();
  // Keep jobs appended while the child was running, even during a partial editor save.
  for (;;) {
    try {
      const latest = readQueue();
      const current = latest.find(item => item?.id === job.id);
      if (!current) {
        console.error('Missing running job', job.id, outcome);
        break;
      }
      Object.assign(current, outcome, { finishedAt });
      save(latest);
      break;
    } catch (error) {
      console.error(error.message);
      await sleep(3000);
    }
  }
  console.log(finishedAt, job.agent, outcome.status);
  return true;
}

async function watch() {
  if (!fs.existsSync(queue)) save([]);
  console.log('Watching', queue);
  for (;;) {
    try {
      if (await runNext()) continue;
    } catch (error) {
      console.error(error.message);
    }
    await sleep(3000);
  }
}

if (require.main === module) {
  // Windows releases the named pipe when the process exits.
  const lock = net.createServer(socket => socket.destroy());
  lock.on('error', error => {
    console.error(error.code === 'EADDRINUSE' ? 'Watcher already running' : error);
    process.exitCode = 1;
  });
  lock.listen('\\\\.\\pipe\\vibe-watcher', () => watch().catch(error => {
    console.error(error);
    lock.close();
    process.exitCode = 1;
  }));
}

module.exports = { runNext, executable };
