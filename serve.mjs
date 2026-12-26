import http from 'node:http';
import {readFile} from 'node:fs/promises';
const files=new Map([['/','index.html'],['/index.html','index.html'],['/app.css','app.css'],['/app.mjs','app.mjs'],['/scene.mjs','scene.mjs'],['/renderer.mjs','renderer.mjs'],['/regression-capture.mjs','regression-capture.mjs'],['/regression-ui.mjs','regression-ui.mjs'],['/regression-compare.mjs','regression-compare.mjs'],['/regression-suite.mjs','regression-suite.mjs'],['/math.mjs','math.mjs'],['/ply.mjs','ply.mjs'],['/atrium-reference.png','atrium-reference.png']]);
const mime={html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',mjs:'text/javascript; charset=utf-8',png:'image/png'};
const port=Number(process.env.PORT||4174);
if(!Number.isInteger(port)||port<0||port>65535)throw new Error('Invalid port');
const server=http.createServer(async(req,res)=>{
 res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
 if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405);res.end();return;}
 const file=files.get(req.url?.split('?')[0]);if(!file){res.writeHead(404);res.end('Not found');return;}
 try{const data=await readFile(new URL('./web/'+file,import.meta.url));res.writeHead(200,{'Content-Type':mime[file.split('.').pop()]});res.end(req.method==='HEAD'?undefined:data);}
 catch{res.writeHead(500);res.end('Asset unavailable');}
});
server.listen(port,'127.0.0.1',()=>console.log('Splatfield: http://127.0.0.1:'+server.address().port));
