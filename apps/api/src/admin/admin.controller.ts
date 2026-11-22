import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { AuditContext } from '../audit/audit.service';
import { AuditCtx, RequirePermissions } from '../auth/decorators';
import { AdminService } from './admin.service';
import { CreateRoleDto, CreateUserDto, UpdateRoleDto, UpdateUserDto } from './dto';

@RequirePermissions('user.manage')
@Controller('admin')
export class AdminController {
  constructor(private svc: AdminService) {}

  @Get('users')
  listUsers() {
    return this.svc.listUsers();
  }

  @Post('users')
  createUser(@AuditCtx() ctx: AuditContext, @Body() dto: CreateUserDto) {
    return this.svc.createUser(ctx, dto);
  }

  @Patch('users/:id')
  updateUser(@AuditCtx() ctx: AuditContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateUserDto) {
    return this.svc.updateUser(ctx, id, dto);
  }

  @Get('roles')
  listRoles() {
    return this.svc.listRoles();
  }

  @Post('roles')
  createRole(@AuditCtx() ctx: AuditContext, @Body() dto: CreateRoleDto) {
    return this.svc.createRole(ctx, dto);
  }

  @Patch('roles/:id')
  updateRole(@AuditCtx() ctx: AuditContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateRoleDto) {
    return this.svc.updateRole(ctx, id, dto);
  }

  @Delete('roles/:id')
  deleteRole(@AuditCtx() ctx: AuditContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.deleteRole(ctx, id);
  }

  // ───────── Denetim İzi & Aktivite Logları ─────────
  @Get('audit-logs/stats')
  getAuditStats() {
    return this.svc.getAuditStats();
  }

  @Get('audit-logs')
  listAuditLogs(
    @Query('userId') userId?: string,
    @Query('category') category?: string,
    @Query('action') action?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('search') search?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.svc.listAuditLogs({
      userId,
      category,
      action,
      startDate,
      endDate,
      search,
      page: page ? parseInt(page, 10) : undefined,
      limit: limit ? parseInt(limit, 10) : undefined,
    });
  }
}
