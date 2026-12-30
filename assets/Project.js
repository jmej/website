class Project {
  constructor(name, subtitle, description, mainImage, moreImages, video) {
    this.name = name;
    this.subtitle = subtitle;
    this.description = description;
    this.mainImage = mainImage;
    this.moreImages = moreImages;
    this.video = video;
  }

  static fromJSON(data) {
    return new Project(
      data.name,
      data.subtitle || '',
      data.description,
      data['main-image'],
      data['more-images'],
      data.video
    );
  }
}