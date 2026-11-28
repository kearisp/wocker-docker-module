import {
    Injectable,
    Optional,
    DockerService as CoreDockerService,
    LogService,
    StdoutService,
    WriteStreamService
} from "@wocker/core";
import {Duplex} from "node:stream";
import type Docker from "dockerode";
import type {Container, Volume} from "dockerode";
import {ContainerService} from "./ContainerService";
import {ModemService} from "./ModemService";
import {ImageService} from "./ImageService";


@Injectable("DOCKER_SERVICE")
export class DockerService extends CoreDockerService {
    public constructor(
        protected readonly modemService: ModemService,
        protected readonly containerService: ContainerService,
        protected readonly imageService: ImageService,
        @Optional()
        protected readonly stdoutService: StdoutService = new WriteStreamService(process.stdout),
        protected readonly logService: LogService
    ) {
        super();
    }

    public get docker(): Docker {
        return this.modemService.docker;
    }

    public async createVolume(name: string, options: CoreDockerService.CreateVolumeOptions = {}): Promise<Volume> {
        const {
            Driver = "local",
            ...rest
        } = options;

        return await this.docker.createVolume({
            ...rest,
            Name: name,
            Driver
        });
    }

    public async hasVolume(name: string): Promise<boolean> {
        const volume = await this.getVolume(name);

        try {
            await volume.inspect();

            return true;
        }
        catch(err) {
            return false;
        }
    }

    public async getVolume(name: string): Promise<Volume> {
        return this.docker.getVolume(name);
    }

    public async rmVolume(name: string): Promise<void> {
        const volume = await this.getVolume(name);

        await volume.remove();
    }

    public async createContainer(params: CoreDockerService.CreateContainerParams): Promise<Container> {
        return this.containerService.create(params);
    }

    public async getContainer(name: string | string[]): Promise<Container | null> {
        return this.containerService.get(name);
    }

    public async listContainer(params: CoreDockerService.ListContainerParams) {
        return this.containerService.list(params);
    }

    public async removeContainer(name: string): Promise<void> {
        await this.containerService.rm(name);
    }

    public async buildImage(params: ImageService.BuildOptions): Promise<void> {
        await this.imageService.build(params);
    }

    public async imageExists(tag: string): Promise<boolean> {
        return this.imageService.exists(tag);
    }

    public async imageRm(tag: string, force: boolean = false): Promise<void> {
        await this.imageService.rm(tag, force);
    }

    public async imageLs(options?: CoreDockerService.ImageLSOptions) {
        return this.imageService.list(options);
    }

    public async pullImage(tag: string): Promise<void> {
        await this.imageService.pull(tag);
    }

    public async attach(containerOrName: string | Container): Promise<NodeJS.ReadWriteStream | null> {
        let container: Container | null = typeof containerOrName === "string"
            ? await this.getContainer(containerOrName)
            : containerOrName;

        if(!container) {
            return null;
        }

        const stream: NodeJS.ReadWriteStream = await container.attach({
            stream: true,
            hijack: true,
            stdin: true,
            stdout: true,
            stderr: true,
            logs: true,
            detachKeys: "ctrl-d"
        });

        await this.attachStream(stream);

        const handleResize = (): void => {
            const [width, height] = this.stdoutService.getWindowSize();

            container.resize({
                w: width,
                h: height
            });
        };

        this.stdoutService.on("resize", handleResize);

        handleResize();

        return stream;
    }

    public async attachStream(stream: NodeJS.ReadWriteStream): Promise<NodeJS.ReadWriteStream> {
        return this.modemService.attachStream(stream);
    }

    public async exec(
        nameOrContainer: string | Container,
        options: CoreDockerService.ExecParams,
        _tty?: boolean
    ): Promise<Duplex | null> {
        return this.containerService.exec(nameOrContainer, options, _tty);
    }

    public async logs(containerOrName: CoreDockerService.ContainerOrName, params?: CoreDockerService.LogsParams): Promise<NodeJS.ReadableStream | null> {
        return this.containerService.logs(containerOrName, params);
    }

    public async followProgress(stream: NodeJS.ReadableStream): Promise<void> {
        await this.modemService.followProgress(stream);
    }
}

export namespace DockerService {

}
