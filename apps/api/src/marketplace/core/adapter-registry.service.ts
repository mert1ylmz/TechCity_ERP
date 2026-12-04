import { BadRequestException, Injectable } from '@nestjs/common';
import { MarketplaceChannel } from '@prisma/client';
import { AmazonAdapter } from '../adapters/amazon/amazon.adapter';
import { HepsiburadaAdapter } from '../adapters/hepsiburada/hepsiburada.adapter';
import { IdefixAdapter } from '../adapters/idefix/idefix.adapter';
import { N11Adapter } from '../adapters/n11/n11.adapter';
import { TrendyolAdapter } from '../adapters/trendyol/trendyol.adapter';
import {
  ICatalogAdapter,
  IInventoryPriceAdapter,
  IInvoiceAdapter,
  IMarketplaceCoreAdapter,
  IOrderAdapter,
  IReturnAdapter,
  IShipmentAdapter,
} from '../interfaces/marketplace.interfaces';

export type RegisteredMarketplaceAdapter = IMarketplaceCoreAdapter &
  Partial<IInventoryPriceAdapter> &
  Partial<IOrderAdapter> &
  Partial<IInvoiceAdapter> &
  Partial<IReturnAdapter> &
  Partial<IShipmentAdapter> &
  Partial<ICatalogAdapter>;

@Injectable()
export class AdapterRegistryService {
  private readonly adapters = new Map<MarketplaceChannel, RegisteredMarketplaceAdapter>();

  constructor(
    private readonly n11Adapter: N11Adapter,
    private readonly trendyolAdapter: TrendyolAdapter,
    private readonly hepsiburadaAdapter: HepsiburadaAdapter,
    private readonly amazonAdapter: AmazonAdapter,
    private readonly idefixAdapter: IdefixAdapter,
  ) {
    this.register(this.n11Adapter);
    this.register(this.trendyolAdapter);
    this.register(this.hepsiburadaAdapter);
    this.register(this.amazonAdapter);
    this.register(this.idefixAdapter);
  }

  register(adapter: RegisteredMarketplaceAdapter): void {
    this.adapters.set(adapter.channel, adapter);
  }

  getAdapter(channel: MarketplaceChannel): RegisteredMarketplaceAdapter {
    const adapter = this.adapters.get(channel);
    if (!adapter) {
      throw new BadRequestException(`${channel} kanalı için adapter henüz aktif değil.`);
    }
    return adapter;
  }

  listSupportedChannels() {
    return Array.from(this.adapters.values()).map((a) => ({
      channel: a.channel,
      capabilities: a.getCapabilities(),
    }));
  }
}
