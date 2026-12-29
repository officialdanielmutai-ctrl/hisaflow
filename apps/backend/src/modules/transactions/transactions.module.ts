import { Module } from '@nestjs/common';
import { TransactionsController } from './transactions.controller';
import { TransactionsService } from './transactions.service';
import { AlertsModule } from '../alerts/alerts.module';
import { FinanceModule } from '../finance/finance.module';
import { TaxModule } from '../tax/tax.module';
import { StockMovementModule } from '../stock/stock-movement.module';

@Module({
  imports: [AlertsModule, FinanceModule, TaxModule, StockMovementModule],
  controllers: [TransactionsController],
  providers: [TransactionsService],
  exports: [TransactionsService],
})
export class TransactionsModule {}
