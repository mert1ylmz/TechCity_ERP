import http from 'node:http';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const HOST = process.env.PRINT_AGENT_HOST?.trim() || '127.0.0.1';
const PORT = Number(process.env.PRINT_AGENT_PORT) || 9191;

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Access-Control-Request-Private-Network');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
}

function sendJson(res, statusCode, payload) {
  setCorsHeaders(res);
  res.statusCode = statusCode;
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        reject(new Error('İstek gövdesi 2 MB sınırını aşıyor'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('Geçersiz JSON gövdesi'));
      }
    });
    req.on('error', reject);
  });
}

function suggestProtocol(name = '', driver = '') {
  const hay = `${name} ${driver}`.toLowerCase();
  if (/(zebra|zd\d|gk\d|gx\d|zt\d|zdesigner|zpl)/i.test(hay)) return 'zpl';
  return 'tspl';
}

async function listPrinters() {
  if (process.platform === 'win32') {
    const psScript = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;',
      '$list = @(Get-Printer | Select-Object Name, Default, DriverName, PortName);',
      '$list | ConvertTo-Json -Compress',
    ].join(' ');
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { timeout: 8000, windowsHide: true },
    );
    const trimmed = (stdout || '').trim();
    if (!trimmed) return [];
    const parsed = JSON.parse(trimmed);
    const items = Array.isArray(parsed) ? parsed : [parsed];
    return items
      .filter((p) => p && p.Name)
      .map((p) => ({
        name: String(p.Name),
        isDefault: Boolean(p.Default),
        driverName: p.DriverName ? String(p.DriverName) : undefined,
        portName: p.PortName ? String(p.PortName) : undefined,
        suggestedProtocol: suggestProtocol(p.Name, p.DriverName),
      }));
  }

  // Linux / macOS (CUPS)
  let defaultName = '';
  try {
    const { stdout: defOut } = await execFileAsync('lpstat', ['-d'], { timeout: 4000 });
    const m = defOut.match(/:\s*(.+)$/);
    if (m) defaultName = m[1].trim();
  } catch {
    // varsayılan yazıcı tanımlı olmayabilir
  }

  let listOut = '';
  try {
    const res = await execFileAsync('lpstat', ['-p'], { timeout: 4000 });
    listOut = res.stdout || '';
  } catch {
    return [];
  }

  const printers = [];
  for (const line of listOut.split(/\r?\n/)) {
    // Örn: "printer Zebra_ZD421 is idle." veya Türkçe CUPS: "yazıcı Zjiang_9210 boşta."
    const m = line.match(/^(?:printer|yazıcı)\s+(\S+)/i);
    if (m) {
      const name = m[1].trim();
      printers.push({
        name,
        isDefault: name === defaultName,
        suggestedProtocol: suggestProtocol(name),
      });
    }
  }
  return printers;
}

async function sendRawToPrinter(printerName, rawData) {
  const safeName = String(printerName || '').trim();
  if (!safeName) throw new Error('Yazıcı adı boş olamaz');
  const rawNormalized = String(rawData || '').replace(/\r?\n/g, '\r\n');
  const payload = rawNormalized.endsWith('\r\n') ? rawNormalized : `${rawNormalized}\r\n`;
  if (!payload.trim()) throw new Error('Yazdırılacak veri boş');

  const tmpFile = path.join(os.tmpdir(), `techcity-lbl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.prn`);
  await fs.writeFile(tmpFile, Buffer.from(payload, 'utf8'));

  try {
    if (process.platform === 'win32') {
      const psScript = [
        '$ErrorActionPreference = "Stop";',
        '$printer = $env:TC_PRINTER_NAME;',
        '$file = $env:TC_RAW_FILE;',
        '$bytes = [System.IO.File]::ReadAllBytes($file);',
        '$code = @"',
        'using System;',
        'using System.Runtime.InteropServices;',
        'public class RawPrinterHelper {',
        '  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]',
        '  public class DOCINFOW {',
        '    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;',
        '    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;',
        '    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;',
        '  }',
        '  [DllImport("winspool.drv", EntryPoint="OpenPrinterW", SetLastError=true, CharSet=CharSet.Unicode)]',
        '  public static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);',
        '  [DllImport("winspool.drv", SetLastError=true)] public static extern bool ClosePrinter(IntPtr hPrinter);',
        '  [DllImport("winspool.drv", EntryPoint="StartDocPrinterW", SetLastError=true, CharSet=CharSet.Unicode)]',
        '  public static extern int StartDocPrinter(IntPtr hPrinter, int level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOW di);',
        '  [DllImport("winspool.drv", SetLastError=true)] public static extern bool EndDocPrinter(IntPtr hPrinter);',
        '  [DllImport("winspool.drv", SetLastError=true)] public static extern bool StartPagePrinter(IntPtr hPrinter);',
        '  [DllImport("winspool.drv", SetLastError=true)] public static extern bool EndPagePrinter(IntPtr hPrinter);',
        '  [DllImport("winspool.drv", SetLastError=true)] public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, int dwCount, out int dwWritten);',
        '  public static int SendBytes(string printerName, byte[] bytes) {',
        '    IntPtr hPrinter = IntPtr.Zero;',
        '    if (!OpenPrinter(printerName, out hPrinter, IntPtr.Zero)) throw new Exception("Yazici acilamadi (" + Marshal.GetLastWin32Error() + "): " + printerName);',
        '    try {',
        '      var di = new DOCINFOW { pDocName = "TechCity ERP Label", pDataType = "RAW" };',
        '      if (StartDocPrinter(hPrinter, 1, di) <= 0) throw new Exception("StartDocPrinter hatasi: " + Marshal.GetLastWin32Error());',
        '      try {',
        '        if (!StartPagePrinter(hPrinter)) throw new Exception("StartPagePrinter hatasi");',
        '        IntPtr pUnmanagedBytes = Marshal.AllocCoTaskMem(bytes.Length);',
        '        int written = 0;',
        '        try {',
        '          Marshal.Copy(bytes, 0, pUnmanagedBytes, bytes.Length);',
        '          if (!WritePrinter(hPrinter, pUnmanagedBytes, bytes.Length, out written)) throw new Exception("WritePrinter hatasi: " + Marshal.GetLastWin32Error());',
        '        } finally { Marshal.FreeCoTaskMem(pUnmanagedBytes); }',
        '        EndPagePrinter(hPrinter);',
        '        return written;',
        '      } finally { EndDocPrinter(hPrinter); }',
        '    } finally { ClosePrinter(hPrinter); }',
        '  }',
        '}',
        '"@;',
        'Add-Type -TypeDefinition $code -Language CSharp;',
        '$w = [RawPrinterHelper]::SendBytes($printer, $bytes);',
        'Write-Output "WRITTEN:$w";',
      ].join('\r\n');

      const encodedCmd = Buffer.from(psScript, 'utf16le').toString('base64');
      const { stdout, stderr } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodedCmd],
        {
          timeout: 12000,
          windowsHide: true,
          env: { ...process.env, TC_PRINTER_NAME: safeName, TC_RAW_FILE: tmpFile },
        },
      );
      if (stderr && stderr.trim()) {
        console.warn('[Print Agent Win32 stderr]', stderr.trim());
      }
      const m = (stdout || '').match(/WRITTEN:(\d+)/);
      return m ? Number(m[1]) : Buffer.byteLength(payload, 'utf8');
    }

    // Linux / macOS (CUPS raw mode)
    await execFileAsync('lp', ['-d', safeName, '-o', 'raw', tmpFile], { timeout: 10000 });
    return Buffer.byteLength(payload, 'utf8');
  } finally {
    await fs.unlink(tmpFile).catch(() => {});
  }
}

export function createPrintAgentServer() {
  return http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`);

    if (req.method === 'OPTIONS') {
      setCorsHeaders(res);
      res.statusCode = 204;
      res.end();
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        service: 'techcity-print-agent',
        version: '1.1.0',
        platform: process.platform,
      });
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/printers') {
      try {
        const printers = await listPrinters();
        console.log(`[Print Agent] Yazıcılar tarandı: ${printers.length} adet (${printers.map((p) => p.name).join(', ') || 'yok'})`);
        sendJson(res, 200, { ok: true, platform: process.platform, printers });
      } catch (err) {
        console.error('[Print Agent] Yazıcı listeleme hatası:', err?.message || err);
        sendJson(res, 500, { ok: false, message: err?.message || 'Yazıcılar listelenemedi' });
      }
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/print') {
      try {
        const body = await readJsonBody(req);
        const printerName = String(body?.printerName || '').trim();
        const rawData = String(body?.rawData || '');
        const protocol = String(body?.protocol || 'tspl').toLowerCase();
        if (!printerName || !rawData) {
          sendJson(res, 400, { ok: false, message: 'printerName ve rawData alanları zorunludur' });
          return;
        }
        const written = await sendRawToPrinter(printerName, rawData);
        console.log(`[Print Agent] ✓ Gönderildi -> Yazıcı="${printerName}" Dil=${protocol.toUpperCase()} Bayt=${written}`);
        sendJson(res, 200, { ok: true, printerName, protocol, bytes: written });
      } catch (err) {
        console.error('[Print Agent] ✖ Baskı hatası:', err?.message || err);
        sendJson(res, 500, { ok: false, message: err?.message || 'Yazdırma gönderilemedi' });
      }
      return;
    }

    sendJson(res, 404, { ok: false, message: 'Bilinmeyen endpoint' });
  });
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('server.mjs')) {
  const server = createPrintAgentServer();
  server.listen(PORT, HOST, () => {
    console.log(`[TechCity Print Agent] Çalışıyor: http://${HOST}:${PORT} (${process.platform})`);
    console.log('[TechCity Print Agent] Google Print penceresi olmadan direkt USB ZPL/TSPL baskı hazır.');
  });
}
