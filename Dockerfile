FROM node:22-alpine

WORKDIR /app

ENV NODE_ENV=production

# Cài đặt dependencies production trước để tận dụng Docker layer cache
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Sao chép mã nguồn ứng dụng
COPY server.js ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts

# Chạy bằng user không có quyền root để tăng bảo mật
USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npm", "start"]
