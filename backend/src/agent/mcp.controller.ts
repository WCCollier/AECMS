import { All, Controller, Optional, Req, Res, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ArticlesService } from '../articles/articles.service';
import { ProductsService } from '../products/products.service';
import { PagesService } from '../pages/pages.service';
import { MediaService } from '../media/media.service';
import { CommentsService } from '../comments/comments.service';
import { CapabilitiesService } from '../capabilities/capabilities.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../audit/audit.service';
import { RecommendationsService } from '../recommendations/recommendations.service';
import { GraphAdminService } from '../recommendations/graph-admin.service';
import { SingAlongService } from '../sing-along/sing-along.service';
import { AgentAuthGuard } from './agent-auth.guard';
import { buildBackstageServer } from './backstage-tools';
import { buildCustomerServer } from './customer-tools';
import { handleMcpRequest } from './mcp-runtime';

const notAllowed = (res: any) =>
  res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });

/** Stateless MCP over HTTP. Each endpoint has its own tokens (see AgentAuthGuard). */
@Controller('mcp')
export class McpController {
  constructor(
    private articles: ArticlesService,
    private products: ProductsService,
    private pages: PagesService,
    private comments: CommentsService,
    private media: MediaService,
    private caps: CapabilitiesService,
    private prisma: PrismaService,
    private audit: AuditLogService,
    private config: ConfigService,
    private recommendations: RecommendationsService,
    private singAlong: SingAlongService,
    @Optional() private graphAdmin?: GraphAdminService,
  ) {}

  @All('customer')
  @UseGuards(AgentAuthGuard)
  async customer(@Req() req: any, @Res() res: any) {
    if (req.method !== 'POST') return notAllowed(res);
    const server = buildCustomerServer(req.user, {
      articles: this.articles, products: this.products, pages: this.pages, comments: this.comments,
      caps: this.caps, prisma: this.prisma, audit: this.audit, config: this.config,
    });
    await handleMcpRequest(server, req, res);
  }

  @All('backstage')
  @UseGuards(AgentAuthGuard)
  async backstage(@Req() req: any, @Res() res: any) {
    if (req.method !== 'POST') return notAllowed(res);
    const server = buildBackstageServer(req.user, {
      articles: this.articles, products: this.products, pages: this.pages, media: this.media,
      caps: this.caps, prisma: this.prisma, audit: this.audit, config: this.config, recommendations: this.recommendations, singAlong: this.singAlong, graphAdmin: this.graphAdmin,
    });
    await handleMcpRequest(server, req, res);
  }
}
