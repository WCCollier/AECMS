# PRD 06: Deployment & Hosting Strategy

**Version:** 1.1
**Date:** 2026-01-29
**Status:** Draft
**Parent:** [Master PRD](./00-master-prd.md)

## Overview

This document defines the deployment and hosting strategy for AECMS, with emphasis on:
- **Host-agnostic design**: Can be deployed anywhere
- **Free-tier optimization**: Minimize hosting costs
- **Easy deployment**: Simple setup for non-technical users
- **Portability**: Friends can run their own instances

## Requirements

### User Requirements
- Very low traffic (few hits per month)
- Free or near-free hosting costs
- Ability to self-host or use various providers
- Easy for friends to deploy their own copies
- No vendor lock-in

### Technical Requirements
- Containerized application (Docker)
- Standard PostgreSQL (not vendor-specific features)
- Configurable storage (local or S3-compatible)
- Environment-based configuration
- Simple one-command deployment

## Deployment Architecture

### Container-Based Approach

All components run in Docker containers for maximum portability:

```
┌─────────────────────────────────────────┐
│         Frontend Container              │
│           (Next.js)                     │
│         Port: 3000                      │
└─────────────────────────────────────────┘
                  │
┌─────────────────────────────────────────┐
│         Backend Container               │
│           (NestJS)                      │
│         Port: 4000                      │
└─────────────────────────────────────────┘
                  │
      ┌───────────┴───────────┐
      │                       │
┌─────▼──────┐         ┌──────▼─────┐
│ PostgreSQL │         │   Redis    │
│ Container  │         │ Container  │
│            │         │ (Cache +   │
│            │         │  BullMQ)   │
└────────────┘         └────────────┘
      │
┌─────▼──────┐
│   Media    │
│  Storage   │
│  (Volume)  │
└────────────┘
```

### Docker Compose Setup

Single `docker-compose.yml` for entire stack:

```yaml
version: '3.9'

services:
  frontend:
    build: ./frontend
    ports:
      - "3000:3000"
    environment:
      - NEXT_PUBLIC_API_URL=http://backend:4000
    depends_on:
      - backend

  backend:
    build: ./backend
    ports:
      - "4000:4000"
    environment:
      - DATABASE_URL=postgresql://user:pass@db:5432/aecms
      - REDIS_URL=redis://redis:6379
      - JWT_SECRET=${JWT_SECRET}
      - STRIPE_SECRET_KEY=${STRIPE_SECRET_KEY}
    depends_on:
      - db
      - redis
    volumes:
      - ./media:/app/media

  db:
    image: postgres:15-alpine
    environment:
      - POSTGRES_USER=aecms
      - POSTGRES_PASSWORD=${DB_PASSWORD}
      - POSTGRES_DB=aecms
    volumes:
      - postgres_data:/var/lib/postgresql/data

  redis:
    image: redis:7-alpine
    volumes:
      - redis_data:/data

volumes:
  postgres_data:
  redis_data:
```

## Hosting Options (Free Tier Focus)

### Option 1: Multiple Free Services (Recommended for Low Traffic)

**Approach**: Split components across free-tier services

**Frontend**: Vercel or Netlify or Cloudflare Pages
- Vercel Free Tier: 100GB bandwidth, unlimited sites, auto-deploy from Git
- Netlify Free Tier: 100GB bandwidth, 300 build minutes
- Cloudflare Pages Free Tier: Unlimited bandwidth, unlimited sites

**Backend + Database**: Railway, Render, or Fly.io
- Railway Free Trial: $5 credit/month (enough for small app)
- Render Free Tier: 750 hours/month (one always-on service)
- Fly.io Free Tier: 3 shared VMs, 3GB storage

**Database Options**:
- Supabase: 500MB database, 1GB file storage (free forever)
- Neon: 10GB storage, 100 compute hours (free tier)
- Railway: PostgreSQL included in free tier
- Render: PostgreSQL included in free tier

**Media Storage**:
- Cloudflare R2: 10GB free storage, free egress
- Backblaze B2: 10GB free storage
- Local filesystem (if backend has persistent storage)

**Pros**:
- Truly free for low traffic
- Good performance (CDN for frontend)
- Managed services (less maintenance)

**Cons**:
- Multiple services to manage
- Environment variables in multiple places
- May need to wake up (on free tiers)

### Option 2: Single VPS Self-Hosting (Host-Agnostic)

**Approach**: Run entire stack on one server with Docker Compose

**Free/Cheap VPS Options**:
- Oracle Cloud: Always Free tier (2 VMs, 1GB RAM each)
- AWS EC2: t2.micro free for 12 months
- Google Cloud: e2-micro free tier
- Azure: B1S free for 12 months
- Hetzner: €4.51/month (cheapest paid option, excellent value)

**Setup**:
```bash
# Clone repo
git clone https://github.com/yourusername/aecms
cd aecms

# Configure environment
cp .env.example .env
nano .env  # Edit secrets

# Start everything
docker-compose up -d

# Setup Caddy for HTTPS (automatic Let's Encrypt)
# Caddy runs as reverse proxy in front of containers
```

**Pros**:
- Complete control
- True host-agnostic (run anywhere)
- All data in one place
- Easy backup (just backup volumes)
- Can run fully offline if needed

**Cons**:
- Need to manage server security
- Need to setup HTTPS/SSL manually (or use Caddy)
- Single point of failure
- Need backup strategy

### Option 3: Hybrid Approach

**Approach**: Static frontend + self-hosted backend

**Frontend**:
- Next.js Static Export deployed to Vercel/Netlify (free)
- Or GitHub Pages (free, 1GB limit)

**Backend + DB**:
- Self-hosted on free VPS
- Or Railway/Render free tier

**Pros**:
- Best performance for frontend (CDN)
- Backend can be anywhere
- Easy to migrate backend later

**Cons**:
- Slightly more complex setup

## Recommended Setup for Your Use Case

**Phase 1 - MVP (Immediate)**:
```
Frontend: Vercel (free tier, auto-deploy from GitHub)
Backend: Railway (free trial, then $5/month if needed)
Database: Railway PostgreSQL (included)
Redis: Railway Redis (included)
Storage: Local filesystem on Railway (< 1GB)
```

**Cost**: Free for first month, then $5/month if usage is low

**Phase 2 - Production (When Ready)**:
```
Frontend: Vercel (free tier)
Backend: Oracle Cloud Always Free VM (with Docker Compose)
Database: PostgreSQL in Docker (on Oracle Cloud)
Redis: Redis in Docker (on Oracle Cloud)
Storage: Local filesystem or Cloudflare R2 (10GB free)
```

**Cost**: $0/month (truly free)

**Phase 3 - For Friends (Portable)**:
```
Option A: One-click Render/Railway deploy button
Option B: Docker Compose file + setup script
Option C: Pre-configured DigitalOcean/Hetzner droplet image
```

## Host-Agnostic Design Patterns

### 1. Twelve-Factor App Principles
- Configuration via environment variables
- Treat backing services as attached resources
- Port binding (not assuming specific ports)
- Stateless processes
- Disposable processes

### 2. Environment Configuration

`.env.example`:
```bash
# Application
NODE_ENV=production
APP_URL=https://yourdomain.com
API_URL=https://api.yourdomain.com

# Database
DATABASE_URL=postgresql://user:pass@localhost:5432/aecms

# Redis
REDIS_URL=redis://localhost:6379

# JWT
JWT_SECRET=your-secret-here
JWT_EXPIRATION=15m
REFRESH_TOKEN_EXPIRATION_FRONT_DOOR=persistent  # No expiry until logout
REFRESH_TOKEN_EXPIRATION_BACK_DOOR=7d           # 7-day max for admin

# Payments
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
PAYPAL_CLIENT_ID=...
PAYPAL_CLIENT_SECRET=...
AMAZON_PAY_PUBLIC_KEY_ID=...
AMAZON_PAY_PRIVATE_KEY_PATH=...
AMAZON_PAY_STORE_ID=...
AMAZON_PAY_MERCHANT_ID=...

# Google OAuth
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...

# Apple OAuth
APPLE_CLIENT_ID=...
APPLE_CLIENT_SECRET=...

# Storage
STORAGE_TYPE=local  # or s3, r2, b2
S3_BUCKET=your-bucket
S3_REGION=us-east-1
S3_ACCESS_KEY=...
S3_SECRET_KEY=...
S3_ENDPOINT=...  # For S3-compatible services

# Email
EMAIL_PROVIDER=smtp  # or sendgrid, ses, aws-ses
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=...
SMTP_PASS=...
AWS_SES_REGION=us-east-1
AWS_SES_ACCESS_KEY=...
AWS_SES_SECRET_KEY=...

# AI Moderation (Comment filtering)
OPENAI_API_KEY=...  # Free tier for Moderation API

# Security
API_KEY_ENCRYPTION_KEY=...  # 32-byte hex for encrypting API keys in database

# Message Queue (Bull/BullMQ with Redis)
BULL_REDIS_URL=${REDIS_URL}  # Uses same Redis as cache
```

### 3. Storage Abstraction

Backend implements storage interface that can use:
- Local filesystem (development, small deployments)
- AWS S3 (scalable cloud storage)
- Cloudflare R2 (S3-compatible, free egress)
- Backblaze B2 (S3-compatible, cheap)
- Any S3-compatible service

```typescript
// storage.service.ts
export class StorageService {
  constructor(private config: StorageConfig) {
    switch (config.type) {
      case 'local':
        this.provider = new LocalStorageProvider();
        break;
      case 's3':
        this.provider = new S3StorageProvider();
        break;
      case 'r2':
        this.provider = new R2StorageProvider();
        break;
    }
  }

  async upload(file: Buffer, path: string): Promise<string> {
    return this.provider.upload(file, path);
  }

  async delete(path: string): Promise<void> {
    return this.provider.delete(path);
  }

  async getUrl(path: string): Promise<string> {
    return this.provider.getUrl(path);
  }
}
```

## Deployment Methods

### Method 1: Git Push Deployment (Vercel/Netlify)

```bash
# Connect GitHub repo to Vercel
# Push to main branch → auto-deploy

git add .
git commit -m "Update content"
git push origin main
# Vercel automatically builds and deploys
```

### Method 2: Docker Compose (Self-Hosted)

```bash
# First time setup
./scripts/setup.sh

# Deploy updates
git pull
docker-compose build
docker-compose up -d

# Or one command
./scripts/deploy.sh
```

### Method 3: One-Click Deploy Button

For Railway/Render, add deploy button to README:

```markdown
[![Deploy on Railway](https://railway.app/button.svg)](https://railway.app/new/template/...)
```

Clicking provisions entire stack automatically.

## Backup Strategy

### Database Backups

**Automated Daily Backups**:
```bash
#!/bin/bash
# backup.sh
DATE=$(date +%Y%m%d_%H%M%S)
docker exec aecms-db pg_dump -U aecms aecms > "backups/db_${DATE}.sql"

# Keep only last 30 days
find backups -name "db_*.sql" -mtime +30 -delete
```

Add to crontab:
```
0 2 * * * /path/to/backup.sh
```

### Media Backups

**Local Storage**:
- Rsync to backup server
- Sync to cloud storage (Backblaze, S3)

**Cloud Storage**:
- Usually has versioning/redundancy built-in
- Configure lifecycle policies

### Full System Backup

For Docker Compose setup:
```bash
# Backup volumes
docker-compose down
tar -czf aecms-backup-$(date +%Y%m%d).tar.gz \
  docker-compose.yml \
  .env \
  postgres_data/ \
  redis_data/ \
  media/

docker-compose up -d
```

## SSL/HTTPS Setup

### Option 1: Automatic (Vercel/Netlify/Railway)
- HTTPS automatic with custom domains
- Auto-renewing certificates

### Option 2: Caddy Reverse Proxy (Self-Hosted)

Add to `docker-compose.yml`:
```yaml
caddy:
  image: caddy:2-alpine
  ports:
    - "80:80"
    - "443:443"
  volumes:
    - ./Caddyfile:/etc/caddy/Caddyfile
    - caddy_data:/data
    - caddy_config:/config
```

`Caddyfile`:
```
yourdomain.com {
  reverse_proxy frontend:3000
}

api.yourdomain.com {
  reverse_proxy backend:4000
}
```

Caddy automatically gets Let's Encrypt certificates.

### Option 3: Cloudflare (Free CDN + SSL)
- Point domain to Cloudflare
- Cloudflare provides free SSL
- Also provides DDoS protection and caching

## Domain Aliasing (Secondary Domains)

*Added 2026-07-13 — backfilling original design intent that predates this document's last revision. Built across Phase 8 (`docs/phases/PHASE_8_COMPLETION_REPORT.md` — data model, DNS verification, backstage CRUD) and Phase 17 (`docs/phases/PHASE_17_PLAN.md` — routing logic). See PRD 04 § Domain Aliasing Architecture for the technical mechanism.*

### Why this exists

Single-tenant-per-installation (see Master PRD § Key Decisions) doesn't mean single-*domain*. A site owner frequently owns more than one domain — commonly a personal/vanity domain alongside the primary site domain — and wants visitors of a secondary domain routed into a specific section of the one CMS instance, without standing up a second deployment. Domain Aliasing lets the owner register any number of secondary domains and mount each onto an internal route of the primary site, entirely from the backstage.

### Capabilities

- **Mount-point routing**: a secondary domain is bound to one internal path (e.g. `secondary.com` → `/author`). Sub-paths flow through automatically — `secondary.com/bio` resolves to `/author/bio` on the primary site — so the alias behaves as a scoped micro-site rooted at that path, not a single-URL redirect.
- **Ownership verification**: a DNS TXT record challenge (`_aecms-verify.<domain>`) proves control of the domain before an alias can be activated.
- **Two routing modes**:
  - **Redirect** (implemented, live) — a 301 sends the visitor's browser to the primary domain; the address bar changes.
  - **Transparent proxy** (partially implemented; see PRD 04 and FR-018) — content is served under the secondary domain without changing the address bar, via a same-server rewrite. This is the more technically involved mode — see PRD 04 for the caveats (absolute links, canonical URLs, TLS coverage).
- **Path-specific overrides** (planned — FR-018) — beyond the domain's single default mount point, an owner will be able to map an individual sub-path on the secondary domain to an entirely unrelated part of the primary site's content tree (e.g. `secondary.com/reviews` → `primary.com/fantasy/reviews`, independent of that domain's default `/author` mount point).

### Explicitly not multi-tenancy

This feature routes multiple *domains* to one *single-tenant installation* — it does not create isolated tenants, separate databases, or separate content trees. It is the inverse of multi-tenancy: many entry points, one site. This is consistent with the Master PRD's explicit rejection of multi-tenancy as a project goal.

### Current status

Redirect mode is live and in production use (`fantasyvreality.com` is the primary domain; at least one secondary domain aliases to it). Path-specific overrides and transparent proxy mode are specified in FR-018 (not yet built).

## Performance Optimization for Free Tier

### Database
- Use indexes on frequently queried columns
- Connection pooling (max 10 connections on free tiers)
- Cache queries in Redis

### Frontend
- Static generation where possible (Next.js SSG)
- Image optimization (Next.js Image)
- Code splitting
- Lazy loading

### Backend
- Response caching
- Compress responses (gzip)
- Rate limiting to prevent abuse

### Storage
- Image compression before upload
- Lazy loading images
- Use CDN for media (Cloudflare R2 has free egress)

## Monitoring (Free Options)

- **Uptime**: UptimeRobot (50 monitors free)
- **Errors**: Sentry (5k errors/month free)
- **Analytics**: Umami (self-hosted, privacy-friendly)
- **Logs**: Built-in Docker logs + Logtail free tier

## Documentation for Friends

Create comprehensive setup docs:

1. **Quick Start Guide** (`docs/QUICK_START.md`)
2. **Self-Hosting Guide** (`docs/SELF_HOSTING.md`)
3. **Railway Deploy Guide** (`docs/RAILWAY_DEPLOY.md`)
4. **Environment Variables** (`docs/CONFIGURATION.md`)
5. **Troubleshooting** (`docs/TROUBLESHOOTING.md`)

## Migration Path

Easy to move between hosts:

1. **Export data**: `npm run export` (creates SQL dump + media archive)
2. **Setup new host**: Deploy containers
3. **Import data**: `npm run import backup.tar.gz`
4. **Update DNS**: Point domain to new host

## Estimated Costs

### Fully Free Setup
```
Frontend: Vercel Free Tier - $0
Backend: Oracle Cloud Always Free - $0
Database: Included - $0
Redis: Included - $0
Storage: Cloudflare R2 (10GB) - $0
Domain: Namecheap (~$10/year)
SSL: Let's Encrypt - $0

Total: ~$10/year (just domain)
```

### Low-Cost Setup (More Performance)
```
Frontend: Vercel Free Tier - $0
Backend: Hetzner VPS - €4.51/month
Database: Included - $0
Redis: Included - $0
Storage: Hetzner volume - Included
Domain: ~$10/year
SSL: Let's Encrypt - $0

Total: ~$60/year (~$5/month)
```

### For Friends
- Each person deploys their own instance
- Same free/low-cost options available
- Provide pre-configured setup scripts

## Success Metrics

- Deployment time < 30 minutes (for technical users)
- Total monthly cost: $0-5
- Can migrate to new host in < 1 hour
- Works on any platform supporting Docker
- Friends can deploy without assistance (with good docs)

## Open Questions

1. Do you want a one-click installer script?
2. Should we create pre-configured Droplet/VM images?
3. Do you need offline/air-gapped installation support?
4. Should we provide managed hosting service for friends (charge small fee)?
