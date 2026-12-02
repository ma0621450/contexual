import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service';
import { GoogleAuthService } from './google-auth.service';
import { CurrentUser } from './decorators/current-user.decorator';
import {
  ChangePasswordDto,
  ForgotPasswordDto,
  LoginDto,
  RegisterDto,
  ResetPasswordDto,
  UpdateProfileDto,
  VerifyEmailDto,
} from './dto/auth.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { LocalAuthGuard } from './guards/local-auth.guard';
import { MFA_PENDING_COOKIE, REFRESH_TOKEN_COOKIE } from './auth.types';
import { clientIp } from '../config/trust-proxy';
import type { AuthUser } from './auth.types';

type UploadedFilePayload = {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
};

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly googleAuthService: GoogleAuthService,
  ) {}

  private getRefreshTokenFromRequest(req: Request): string | undefined {
    return this.readCookie(req, REFRESH_TOKEN_COOKIE);
  }

  private getPendingTokenFromRequest(req: Request): string | undefined {
    return this.readCookie(req, MFA_PENDING_COOKIE);
  }

  private readCookie(req: Request, name: string): string | undefined {
    const rawToken: unknown = req.cookies?.[name];
    return typeof rawToken === 'string' ? rawToken : undefined;
  }

  @Post('register')
  async register(
    @Body() dto: RegisterDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.authService.register(
      dto.name,
      dto.email,
      dto.password,
      res,
      clientIp(req),
    );
  }

  @Get('google')
  beginGoogle(
    @Query('from') from: string | undefined,
    @Query('screen') screen: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    return this.googleAuthService.begin(res, from, screen, clientIp(req));
  }

  @Get('google/callback')
  googleCallback(@Req() req: Request, @Res() res: Response) {
    return this.googleAuthService.complete(req, res);
  }

  @Post('login')
  @UseGuards(LocalAuthGuard)
  @HttpCode(200)
  async login(
    @Body() dto: LoginDto,
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    void dto;
    return this.authService.login(user, res);
  }

  @Post('verify-email')
  @UseGuards(JwtAuthGuard)
  @HttpCode(200)
  async verifyEmail(
    @Body() dto: VerifyEmailDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.authService.verifyEmail(user, dto.otp, res, clientIp(req));
  }

  @Post('resend-verification')
  @UseGuards(JwtAuthGuard)
  @HttpCode(200)
  resendVerification(@CurrentUser() user: AuthUser, @Req() req: Request) {
    return this.authService.resendVerification(user, clientIp(req));
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.authService.refresh(this.getRefreshTokenFromRequest(req), res);
  }

  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.authService.logout(
      this.getRefreshTokenFromRequest(req),
      res,
      this.getPendingTokenFromRequest(req),
    );
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  getMe(@CurrentUser() user: AuthUser) {
    return this.authService.getMe(user);
  }

  @Patch('profile')
  @UseGuards(JwtAuthGuard)
  updateProfile(@CurrentUser() user: AuthUser, @Body() dto: UpdateProfileDto) {
    return this.authService.updateProfile(user, dto.name);
  }

  @Post('profile/avatar')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 2_000_000 } }),
  )
  updateAvatar(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file?: UploadedFilePayload,
  ) {
    if (!file) throw new BadRequestException('Choose a profile photo');
    return this.authService.updateAvatar(user, file);
  }

  @Delete('profile/avatar')
  @UseGuards(JwtAuthGuard)
  @HttpCode(200)
  removeAvatar(@CurrentUser() user: AuthUser) {
    return this.authService.removeAvatar(user);
  }

  @Get('profile/avatar')
  @UseGuards(JwtAuthGuard)
  @Header('Cache-Control', 'private, max-age=3600')
  async getAvatar(
    @CurrentUser() user: AuthUser,
    @Res() res: Response,
  ) {
    const avatar = await this.authService.getAvatar(user);
    res.setHeader('Content-Type', avatar.contentType);
    res.send(avatar.body);
  }

  @Post('change-password')
  @UseGuards(JwtAuthGuard)
  @HttpCode(200)
  changePassword(
    @CurrentUser() user: AuthUser,
    @Body() dto: ChangePasswordDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.authService.changePassword(
      user,
      dto.currentPassword,
      dto.newPassword,
      res,
    );
  }

  @Post('forgot-password')
  @HttpCode(200)
  forgotPassword(@Body() dto: ForgotPasswordDto, @Req() req: Request) {
    return this.authService.forgotPassword(dto.email, clientIp(req));
  }

  @Post('reset-password')
  @HttpCode(200)
  resetPassword(@Body() dto: ResetPasswordDto, @Req() req: Request) {
    return this.authService.resetPassword(
      dto.token,
      dto.password,
      clientIp(req),
    );
  }
}
