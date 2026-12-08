import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import pg from './apps/api/node_modules/pg/lib/index.js';
import {migrateDatabase} from './apps/api/src/platform/database/migrate.ts';
const env={...process.env,POSTGRES_DB:'audit',POSTGRES_USER:'audit',POSTGRES_PASSWORD:randomUUID(),POSTGRES_PORT:'0'};
const project='forge-audit-'+randomUUID();
const dc=(...args)=>execFileSync('docker',['compose','-p',project,...args],{env,encoding:'utf8'});
try {
 dc('up','-d','--wait','--wait-timeout','45');
 const port=Number(dc('port','postgres','5432').trim().split(':').at(-1));
 assert(port>0);
 const config={host:'127.0.0.1',port,user:'audit',password:env.POSTGRES_PASSWORD,database:'audit',readinessTimeoutMs:1000};
 const db=new pg.Pool(config);
 try {
   await db.query('create database fresh');
   await migrateDatabase(config, '../repro-full-2/apps/api/drizzle');
   const id=randomUUID();
   await db.query("insert into tasks (id,title,completed,created_at,updated_at) values ($1,'kept',true,'2026-01-02','2026-01-02')",[id]);
   const query="select id,title,completed,created_at,updated_at from tasks";
   const before=(await db.query(query)).rows;
   await migrateDatabase(config);
   await migrateDatabase({...config,database:'fresh'});
   assert.deepEqual((await db.query(query)).rows,before);
   const dump=(name)=>dc('exec','-T','postgres','pg_dump','--schema-only','--schema=public','--no-owner','--no-privileges','-U','audit',name).replace(/^\\(?:un)?restrict .*$/gm,'');
   const fresh=dump('fresh');
   assert.equal(dump('audit'),fresh);
   await db.query('alter table tasks add column stray integer');
   assert.notEqual(dump('audit'),fresh);
   console.log('PASS upgrade kept all fixture fields; normalized public pg_dump matches fresh; extra live column differs');
 } finally { await db.end(); }
} finally { dc('down','--volumes','--timeout','2'); }
