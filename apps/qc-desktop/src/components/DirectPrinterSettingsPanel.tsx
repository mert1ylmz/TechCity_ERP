import { useEffect, useState } from 'react';
import {
  AgentPrinterInfo,
  checkPrintAgentHealth,
  DirectPrinterConfig,
  fetchAgentPrinters,
  getDirectPrinterConfig,
  PrinterProtocol,
  saveDirectPrinterConfig,
  sendLabelsToLocalPrinter,
} from '../utils/directPrint';
import { IconPrinter, IconRefresh } from './Icons';

export function DirectPrinterSettingsPanel({ compact = false }: { compact?: boolean }) {
  const [cfg, setCfg] = useState<DirectPrinterConfig>(() => getDirectPrinterConfig());
  const [agentOnline, setAgentOnline] = useState<boolean | null>(null);
  const [agentPlatform, setAgentPlatform] = useState<string>('');
  const [printers, setPrinters] = useState<AgentPrinterInfo[]>([]);
  const [scanning, setScanning] = useState(false);
  const [testing, setTesting] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const scanPrinters = async (urlOverride?: string) => {
    setScanning(true);
    setErr('');
    setMsg('');
    const targetUrl = urlOverride ?? cfg.agentUrl;
    const health = await checkPrintAgentHealth(targetUrl);
    setAgentOnline(health.ok);
    setAgentPlatform(health.platform || '');
    if (!health.ok) {
      setScanning(false);
      setErr('Yerel Yazıcı Köprüsü (tools/print-agent) çalışmıyor. Bilgisayarda start-windows.bat veya start-linux-mac.sh başlatın.');
      return;
    }
    const res = await fetchAgentPrinters(targetUrl);
    setScanning(false);
    if (!res.ok) {
      setErr(res.error || 'Yazıcılar okunamadı.');
      return;
    }
    setPrinters(res.printers);
    if (res.printers.length === 0) {
      setMsg('Köprü açık ancak sistemde kurulu yazıcı bulunamadı.');
      return;
    }
    if (!cfg.printerName) {
      const preferred =
        res.printers.find((p) => /zjiang|pos-?9210|zebra|zd421/i.test(p.name)) ||
        res.printers.find((p) => p.isDefault) ||
        res.printers[0];
      if (preferred) {
        const next = saveDirectPrinterConfig({
          ...cfg,
          printerName: preferred.name,
          protocol: preferred.suggestedProtocol,
        });
        setCfg(next);
      }
    }
    setMsg(`${res.printers.length} yazıcı bulundu.`);
  };

  useEffect(() => {
    void scanPrinters();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const updateCfg = (patch: Partial<DirectPrinterConfig>) => {
    const next = saveDirectPrinterConfig({ ...cfg, ...patch });
    setCfg(next);
  };

  const handleTestPrint = async () => {
    setTesting(true);
    setErr('');
    setMsg('');
    try {
      await sendLabelsToLocalPrinter(
        [
          {
            unitId: 'test-label',
            erpSerial: '1000099999',
            barcodeCode: '8690000123456',
            productName: 'TechCity USB Direkt Test Etiketi',
          },
        ],
        cfg,
      );
      setMsg(`Test etiketi doğrudan "${cfg.printerName}" (${cfg.protocol.toUpperCase()}) yazıcısına gönderildi.`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="sub-card" style={{ marginBottom: compact ? 0 : 14 }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
          marginBottom: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <IconPrinter size={16} />
          <strong>Direkt USB Sessiz Yazdırma</strong>
          <span className={`badge ${agentOnline ? 'ok' : agentOnline === false ? 'FAIL' : 'neutral'}`}>
            {agentOnline === null ? 'Kontrol ediliyor…' : agentOnline ? `Köprü Açık (${agentPlatform || 'OK'})` : 'Köprü Kapalı'}
          </span>
        </div>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, margin: 0, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={cfg.enabled}
            onChange={(e) => updateCfg({ enabled: e.target.checked })}
          />
          <span>Yazdırma ekranını atla (Direkt USB Bas)</span>
        </label>
      </div>

      {err && <div className="error" style={{ marginBottom: 10 }}>{err}</div>}
      {msg && <div className="success" style={{ marginBottom: 10 }}>{msg}</div>}

      <div className="row" style={{ gap: 10 }}>
        <div className="field" style={{ marginBottom: 0 }}>
          <label htmlFor="qc-printer-target">Hedef USB Yazıcı</label>
          {printers.length > 0 ? (
            <select
              id="qc-printer-target"
              value={cfg.printerName}
              onChange={(e) => {
                const selectedName = e.target.value;
                const found = printers.find((p) => p.name === selectedName);
                updateCfg({
                  printerName: selectedName,
                  ...(found ? { protocol: found.suggestedProtocol } : {}),
                });
              }}
            >
              <option value="">-- Yazıcı seçin --</option>
              {printers.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name} {p.isDefault ? '(Varsayılan)' : ''} [{p.suggestedProtocol.toUpperCase()}]
                </option>
              ))}
            </select>
          ) : (
            <input
              id="qc-printer-target"
              value={cfg.printerName}
              placeholder="Örn. Zjiang POS-9210 veya ZDesigner ZD421"
              onChange={(e) => updateCfg({ printerName: e.target.value })}
            />
          )}
        </div>

        <div className="field" style={{ marginBottom: 0 }}>
          <label htmlFor="qc-printer-protocol">Yazıcı Dili / Modeli</label>
          <select
            id="qc-printer-protocol"
            value={cfg.protocol}
            onChange={(e) => updateCfg({ protocol: e.target.value as PrinterProtocol })}
          >
            <option value="tspl">Zjiang POS-9210 (TSPL)</option>
            <option value="zpl">Zebra ZD421 (ZPL)</option>
          </select>
        </div>

        <div className="field" style={{ marginBottom: 0 }}>
          <label htmlFor="qc-printer-agent">Köprü Adresi</label>
          <input
            id="qc-printer-agent"
            className="mono"
            value={cfg.agentUrl}
            onChange={(e) => updateCfg({ agentUrl: e.target.value })}
          />
        </div>
      </div>

      <div className="toolbar" style={{ marginTop: 12 }}>
        <button type="button" className="sm" disabled={scanning} onClick={() => void scanPrinters()}>
          <IconRefresh size={14} />
          <span>{scanning ? 'Taranıyor…' : 'Yazıcıları Tara'}</span>
        </button>
        <button
          type="button"
          className="sm primary"
          disabled={testing || !cfg.printerName || !agentOnline}
          onClick={() => void handleTestPrint()}
        >
          <IconPrinter size={14} />
          <span>{testing ? 'Gönderiliyor…' : 'Test Etiketi Bas (50×30 mm)'}</span>
        </button>
      </div>
    </div>
  );
}
