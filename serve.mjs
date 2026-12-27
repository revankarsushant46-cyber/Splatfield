import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

// No directory traversal, upload route, remote fetch, or per-user server state.
// Assets are loaded exactly once, so a missing packaged file aborts readiness.
const paths=['index.html','app.css','app.mjs','scene.mjs','renderer.mjs','regression-capture.mjs','regression-ui.mjs','regression-compare.mjs','regression-suite.mjs','editor.mjs','editor-export.mjs','editor-ui.mjs','selection-worker.mjs','edit-quality.mjs','editor-project.mjs','pane-layout.mjs','math.mjs','ply.mjs','atrium-reference.png','space-grotesk.ttf','space-grotesk-OFL.txt','syne.ttf','syne-OFL.txt'];
const mime={html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',mjs:'text/javascript; charset=utf-8',png:'image/png',ttf:'font/ttf',txt:'text/plain; charset=utf-8'};
const csp="default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const health=Buffer.from('{"status":"ok"}\n');
function variant(bytes,encoding){
 return {bytes,encoding,etag:'"'+createHash('sha256').update(bytes).digest('hex')+'"'};
}
export async function loadAssets(base=new URL('./web/',import.meta.url)){
 const entries=await Promise.all(paths.map(async file=>{
  const bytes=await readFile(new URL(file,base)),type=mime[file.split('.').pop()];
  const compressed=type.startsWith('text/')||type.startsWith('application/')?gzipSync(bytes):null;
  return ['/'+file,{type,identity:variant(bytes),gzip:compressed&&compressed.length<bytes.length?variant(compressed,'gzip'):null}];
 }));
 const map=new Map(entries);
 map.set('/',map.get('/index.html'));
 return map;
}
export function serverConfig(env=process.env){
 const host=env.HOST??'127.0.0.1',raw=env.PORT??'4174';
 if(!['127.0.0.1','::1','0.0.0.0','::'].includes(host))throw new Error('HOST must be 127.0.0.1, ::1, 0.0.0.0 or ::');
 if(!/^(0|[1-9]\d{0,4})$/.test(raw)||Number(raw)>65535)throw new Error('PORT must be an integer between 0 and 65535');
 return {host,port:Number(raw)};
}

// Explicit encodings override wildcard; absent identity is acceptable unless
// explicitly excluded or wildcard is zero. Malformed q values are rejected.
function encodingFor(header,asset){
 if(header===undefined)return asset.identity;
 const preferences=new Map();
 for(const field of header.split(',')){
  const [raw,...params]=field.trim().split(';'),name=raw.trim().toLowerCase();
  if(!name)continue;
  let q=1;
  if(params.length){
   const match=params.length===1&&/^\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)\s*$/i.exec(params[0]);
   q=match?Number(match[1]):0;
  }
  // A duplicate with conflicting values is conservatively treated as the lower quality.
  preferences.set(name,Math.min(preferences.get(name)??1,q));
 }
 const wildcard=preferences.get('*'),identity=preferences.get('identity')??(wildcard===0?0:1),gzip=preferences.get('gzip')??wildcard??0;
 if(asset.gzip&&gzip>0&&gzip>=identity)return asset.gzip;
 return identity>0?asset.identity:null;
}
function matchesETag(value,etag){
 return typeof value==='string'&&value.split(',').some(token=>{
  const t=token.trim();return t==='*'||t===etag||t==='W/'+etag;
 });
}
function secure(res){
 res.setHeader('Content-Security-Policy',csp);
 res.setHeader('X-Content-Type-Options','nosniff');
 res.setHeader('X-Frame-Options','DENY');
 res.setHeader('Referrer-Policy','no-referrer');
 res.setHeader('Cross-Origin-Resource-Policy','same-origin');
 res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
 res.setHeader('Cache-Control','no-store');
}
function send(req,res,status,body,type='text/plain; charset=utf-8'){
 const bytes=Buffer.isBuffer(body)?body:Buffer.from(body);
 res.writeHead(status,{'Content-Type':type,'Content-Length':bytes.length});
 res.end(req.method==='HEAD'?undefined:bytes);
}
export function createStaticServer(assets){
 const server=http.createServer({maxHeaderSize:8192,headersTimeout:10000,requestTimeout:15000,keepAliveTimeout:5000},(req,res)=>{
  secure(res);
  const method=req.method;
  if(method!=='GET'&&method!=='HEAD'){
   res.setHeader('Allow','GET, HEAD');res.setHeader('Connection','close');
   send(req,res,405,'Method not allowed\n');return;
  }
  // Refuse request bodies rather than exposing an upload path, including a
  // chunked GET. Connection close avoids reusing a stream with unread bytes.
  if(req.headers['transfer-encoding']||(req.headers['content-length']!==undefined&&req.headers['content-length']!=='0')){
   res.setHeader('Connection','close');send(req,res,400,'Request body not accepted\n');return;
  }
  const path=req.url?.split('?')[0];
  if(path==='/healthz'){send(req,res,200,health,'application/json; charset=utf-8');return;}
  const asset=assets.get(path);
  if(!asset){send(req,res,404,'Not found\n');return;}
  res.setHeader('Vary','Accept-Encoding');
  const selected=encodingFor(req.headers['accept-encoding'],asset);
  if(!selected){send(req,res,406,'No acceptable content encoding\n');return;}
  res.setHeader('ETag',selected.etag);
  // Filenames are not fingerprinted: revalidate even with a stable ETag.
  res.setHeader('Cache-Control','public, no-cache');
  res.setHeader('Content-Type',asset.type);
  if(selected.encoding)res.setHeader('Content-Encoding',selected.encoding);
  if(matchesETag(req.headers['if-none-match'],selected.etag)){res.writeHead(304);res.end();return;}
  res.setHeader('Content-Length',selected.bytes.length);
  res.writeHead(200);res.end(method==='HEAD'?undefined:selected.bytes);
 });
 server.maxRequestsPerSocket=100;
 // Bound inactivity of response sockets too, including a stalled client.
 server.setTimeout(15000,socket=>socket.destroy());
 server.on('checkContinue',(req,res)=>{secure(res);res.setHeader('Connection','close');send(req,res,417,'Expect not supported\n');});
 return server;
}

export async function start(env=process.env){
 const {host,port}=serverConfig(env);
 const assets=await loadAssets();
 const server=createStaticServer(assets);
 await new Promise((resolve,reject)=>{
  server.once('error',reject);server.listen(port,host,()=>{server.removeListener('error',reject);resolve();});
 });
 const addr=host.includes(':')?'['+host+']':host;
 console.log('Splatfield: http://'+addr+':'+server.address().port);
 let shuttingDown=false;
 const stop=()=>{
  if(shuttingDown)return;
  shuttingDown=true;
  const deadline=setTimeout(()=>{server.closeAllConnections();process.exitCode=1;},5000).unref();
  server.close(()=>{clearTimeout(deadline);process.removeListener('SIGTERM',stop);process.removeListener('SIGINT',stop);});
  server.closeIdleConnections();
 };
 process.on('SIGTERM',stop);process.on('SIGINT',stop);
 return server;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 start().catch(error=>{console.error('Splatfield startup failed: '+error.message);process.exitCode=1;});
}
