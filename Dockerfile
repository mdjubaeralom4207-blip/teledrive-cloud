FROM node:20-slim

WORKDIR /app

# Install client dependencies and build frontend
COPY client/package*.json ./client/
RUN npm --prefix client install

COPY client/ ./client/
RUN npm --prefix client run build

# Install server production dependencies
COPY server/package*.json ./server/
RUN npm --prefix server install --omit=dev

COPY server/ ./server/

# Hugging Face Spaces runs containers as non-root UID 1000
RUN useradd -m -u 1000 user \
    && mkdir -p /app/server/data/uploads /tmp/teledrive-uploads \
    && chown -R user:user /app /tmp/teledrive-uploads

USER user

ENV NODE_ENV=production
ENV PORT=7860

EXPOSE 7860

CMD ["node", "server/src/index.js"]
