import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { json, urlencoded, static as expressStatic, Request, Response, NextFunction } from 'express';
import * as path from 'path';
import * as fs from 'fs';
import helmet from 'helmet';
import { gzip } from 'zlib';
import { AppModule } from './app.module';

/** Sunucu içi ağ/LAN trafiğini azaltmak için 1 KB üzerindeki JSON/metin yanıtlarını gzip ile sıkıştırır. */
function gzipMiddleware(req: Request, res: Response, next: NextFunction) {
  const accept = req.headers['accept-encoding'] ?? '';
  if (typeof accept !== 'string' || !accept.includes('gzip')) {
    return next();
  }
  const origJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    const raw = JSON.stringify(body);
    if (!raw || raw.length < 1024 || res.headersSent) {
      return origJson(body);
    }
    gzip(Buffer.from(raw, 'utf8'), (err, buf) => {
      if (err || res.headersSent) {
        return origJson(body);
      }
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.send(buf);
    });
    return res;
  }) as Response['json'];
  next();
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  const bodyLimit = process.env.BODY_LIMIT ?? '25mb';
  app.use(json({ limit: bodyLimit }));
  app.use(urlencoded({ extended: true, limit: bodyLimit }));
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(gzipMiddleware);
  app.enableCors({ origin: process.env.WEB_ORIGIN, credentials: true });
  app.setGlobalPrefix('api');
  const uploadsDir = path.join(process.cwd(), 'uploads');
  fs.mkdirSync(path.join(uploadsDir, 'schemas'), { recursive: true });
  app.use(
    '/api/uploads',
    expressStatic(uploadsDir, {
      setHeaders: (res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      },
    }),
  );
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT ?? 3000));
}
bootstrap();
