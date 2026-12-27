import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
} from 'class-validator';
import { ConnectorProvider } from '@contexual/database';

const GOOGLE_PLUGINS = [
  ConnectorProvider.GOOGLE_DRIVE,
  ConnectorProvider.GOOGLE_GMAIL,
  ConnectorProvider.GOOGLE_CALENDAR,
] as const;

export class ConnectGooglePluginsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @IsIn(GOOGLE_PLUGINS, { each: true })
  plugins!: Array<(typeof GOOGLE_PLUGINS)[number]>;
}
