import {DatabaseSync} from 'node:sqlite';
export class Store {
 constructor(path=':memory:'){this.db=new DatabaseSync(path);this.db.exec(`PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS history(revision INTEGER PRIMARY KEY,body TEXT NOT NULL);`);}
 initialize(snapshot){this.db.prepare('INSERT INTO state VALUES(1,?,?)').run(snapshot.revision,JSON.stringify(snapshot));}
 read(){const r=this.db.prepare('SELECT body FROM state WHERE id=1').get();if(!r)throw Error('Not initialized');return JSON.parse(r.body);}
 commit(expected,next){this.db.exec('BEGIN IMMEDIATE');try{const old=this.read();if(old.revision!==expected||next.revision!==expected+1)throw Error('Revision conflict');this.db.prepare('INSERT INTO history VALUES(?,?)').run(old.revision,JSON.stringify(old));this.db.prepare('UPDATE state SET revision=?,body=? WHERE id=1').run(next.revision,JSON.stringify(next));this.db.exec('COMMIT');}catch(e){this.db.exec('ROLLBACK');throw e;}}
 history(){return this.db.prepare('SELECT body FROM history ORDER BY revision').all().map(r=>JSON.parse(r.body));}
 close(){this.db.close();}
}
