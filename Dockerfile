FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4174
COPY --chown=node:node serve.mjs ./
COPY --chown=node:node web/ ./web/
USER node
EXPOSE 4174
HEALTHCHECK --interval=30s --timeout=4s --start-period=5s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:'+process.env.PORT+'/healthz',{signal:AbortSignal.timeout(2000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","serve.mjs"]
