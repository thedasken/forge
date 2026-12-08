import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {randomUUID,createHash} from 'node:crypto';
import pg from './apps/api/node_modules/pg/lib/index.js';
import {migrateDatabase} from './apps/api/src/platform/database/migrate.ts';
const check=(cmd,args)=>execFileSync(cmd,args,{cwd:'apps/api',encoding:'utf8'}).trim();
const base=resolve('apps/api/drizzle');
const sql=resolve(base,'0000_tasks.sql');
const orig=readFileSync(sql,'utf8');
const env={...process.env,POSTGRES_DB:'audit',POSTGRES_USER:'audit',POSTGRES_PASSWORD:randomUUID(),POSTGRES_PORT:'0'};
const project='forge-audit-'+randomUUID();
const dc=(...args)=>execFileSync('docker',['compose','-p',project,...args],{env,encoding:'utf8'});
try {
  console.log('kit check',check('pnpm',['exec','drizzle-kit','check']));
  console.log('kit generate baseline',check('pnpm',['exec','drizzle-kit','generate']));
  dc('up','-d','--wait','--wait-timeout','45');
  const port=Number(dc('port','postgres','5432').trim().split(':').at(-1));
  assert(port > 0);
  const c={host:'127.0.0.1',port,user:'audit',password:env.POSTGRES_PASSWORD,database:'audit',readinessTimeoutMs:1000};
  const pool=new pg.Pool(c);
  try {
    await migrateDatabase(c);
    const ledger='select hash from drizzle.__drizzle_migrations order by id';
    const old=(await pool.query(ledger)).rows;
    assert.equal(old[0].hash,createHash('sha256').update(orig).digest('hex'));
    writeFileSync(sql,orig+'\n--> statement-breakpoint\nINVALID SQL;\n');
    console.log('kit check after SQL edit',check('pnpm',['exec','drizzle-kit','check']));
    await migrateDatabase(c);
    assert.deepEqual((await pool.query(ledger)).rows,old);
    await pool.query('create database broken');
    await assert.rejects(migrateDatabase({...c,database:'broken'}));
    const broken=new pg.Pool({...c,database:'broken'});
    try {
      assert.equal((await broken.query("select to_regclass('public.tasks') as tasks")).rows[0].tasks,null);
      assert.equal((await broken.query(ledger)).rowCount,0);
    } finally {await broken.end();}
    writeFileSync(sql,orig);
    await pool.query('alter table tasks add column stray integer');
    console.log('kit check after live drift',check('pnpm',['exec','drizzle-kit','check']));
    assert.equal((await pool.query("select column_name from information_schema.columns where table_name='tasks' and column_name='stray'")).rowCount,1);
    console.log('PASS modified applied SQL ignored on replay; fresh failure rolled back task DDL, ledger remains empty; check ignores live drift');
  } finally {await pool.end();}
  const schema='apps/api/src/modules/tasks/infrastructure/schema.ts';
  const file=readFileSync(schema,'utf8');
  assert.match(file,/completed: boolean/);
  writeFileSync(schema,file.replace("    completed: boolean", "    audit: boolean(),\n    completed: boolean"));
  console.log('kit check after model change',check('pnpm',['exec','drizzle-kit','check']));
  const opts={cwd:'apps/api',encoding:'utf8',input:'\n',timeout:10000};
  console.log('kit generate after model change',execFileSync('pnpm',['exec','drizzle-kit','generate'],opts));
  writeFileSync(schema,file);
} finally {
  writeFileSync(sql,orig);
  dc('down','--volumes','--timeout','2');
}
