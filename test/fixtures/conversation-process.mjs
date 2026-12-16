import {createJarvisServer} from '../../src/server.js';
const [directory,origin]=process.argv.slice(2);
const app=createJarvisServer({env:{},config:{devToken:'host-fixture',provider:'llamacpp',llamaUrl:origin,model:'fixture',dataDir:directory}});
app.listen(0,'127.0.0.1',()=>process.send({port:app.address().port}));
process.on('SIGTERM',()=>{
  app.closeAllConnections();app.close(()=>process.exit(0));
});
