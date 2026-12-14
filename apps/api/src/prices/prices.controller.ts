import { type Page, type PageQuery, pageQuerySchema, pageSchema } from '@llm-trace/contracts';
import { Body, Controller, Get, HttpStatus, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Admin } from '../auth/access.js';
import { ApiError, errorResponseSchema } from '../common/errors.js';
import { creationPosition, toPage, uuidCursor } from '../common/pagination.js';
import { PricesRepository } from './prices.repository.js';
import { type CreatePrice, createPriceSchema, type Price, priceSchema } from './prices.schemas.js';

@ApiTags('admin')
@Admin()
@Controller('v1/admin/model-prices')
export class PricesController {
  constructor(private readonly prices: PricesRepository) {}

  @Post()
  @ApiOperation({
    summary: 'Add a price version for a model',
    description:
      'Applies to spans ingested from now on whose start time is at or after effectiveFrom. ' +
      'Costs that are already stored do not change.',
  })
  @ApiResponse({ status: 201, standardSchema: priceSchema })
  @ApiResponse({ status: 409, standardSchema: errorResponseSchema })
  async create(@Body({ schema: createPriceSchema }) body: CreatePrice): Promise<Price> {
    const price = await this.prices.create(body);
    if (price === undefined) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'price_exists',
        'This model already has a price from that time; add one with a different effectiveFrom',
      );
    }
    return price;
  }

  @Get()
  @ApiOperation({ summary: 'List price versions, newest first' })
  @ApiResponse({ status: 200, standardSchema: pageSchema(priceSchema) })
  async list(@Query({ schema: pageQuerySchema }) query: PageQuery): Promise<Page<Price>> {
    const rows = await this.prices.list(query.limit + 1, uuidCursor(query.cursor));
    return toPage(rows, query.limit, creationPosition);
  }
}
