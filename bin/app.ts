#!/usr/bin/env node
import 'source-map-support/register';
import * as cdk from 'aws-cdk-lib';
import { CamundaMediaProcessingStack } from '../media-processing-stack';

const app = new cdk.App();

new CamundaMediaProcessingStack(app, 'CamundaMediaProcessingStack', {
  description: 'Camunda BPM to Step Functions migration — media processing reference implementation',
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION || 'us-east-1',
  },
});
